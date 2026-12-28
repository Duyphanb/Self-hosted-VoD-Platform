package com.vodplatform.auth.config;

import com.vodplatform.auth.security.AccessTokenAuthenticationConverter;
import com.vodplatform.auth.security.ApiAccessDeniedHandler;
import com.vodplatform.auth.security.ApiAuthenticationEntryPoint;
import com.vodplatform.auth.security.AuthEndpoints;
import jakarta.servlet.DispatcherType;
import java.util.List;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationProvider;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.servlet.util.matcher.PathPatternRequestMatcher;
import org.springframework.security.web.util.matcher.OrRequestMatcher;
import org.springframework.security.web.util.matcher.RequestMatcher;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

@Configuration(proxyBeanMethods = false)
@EnableWebSecurity
@EnableMethodSecurity
@EnableConfigurationProperties(CorsProperties.class)
public class SecurityConfiguration {

    private final CorsProperties origins;
    private final com.vodplatform.shared.error.ApiErrorFactory errors;
    private final tools.jackson.databind.ObjectMapper mapper;

    public SecurityConfiguration(CorsProperties origins, com.vodplatform.shared.error.ApiErrorFactory errors,
                                 tools.jackson.databind.ObjectMapper mapper) {
        this.origins = origins;
        this.errors = errors;
        this.mapper = mapper;
    }

    private static final List<String> CORS_ALLOWED_METHODS = List.of(
            HttpMethod.GET.name(),
            HttpMethod.POST.name(),
            HttpMethod.PUT.name(),
            HttpMethod.DELETE.name(),
            HttpMethod.OPTIONS.name()
    );
    private static final List<String> CORS_ALLOWED_HEADERS = List.of(
            "Authorization",
            "Content-Type",
            "X-Request-ID"
    );

    private static final RequestMatcher PUBLIC_ENDPOINTS = new OrRequestMatcher(
            request -> request.getDispatcherType() == DispatcherType.ERROR
                    && request.getRequestURI().equals(request.getContextPath() + "/error"),
            AuthEndpoints.POSTS,
            get("/api/v1/health"),
            get("/actuator/health"),
            get("/actuator/health/**")
    );

    public static final String UNSUPPORTED_MULTIPART = SecurityConfiguration.class.getName() + ".unsupportedMultipart";
    public static final String IMAGE_DEADLINE = SecurityConfiguration.class.getName() + ".imageDeadline";
    public static final RequestMatcher IMAGE_ENDPOINTS = new OrRequestMatcher(
            PathPatternRequestMatcher.pathPattern("/api/v1/titles/{id}/images/**"),
            PathPatternRequestMatcher.pathPattern("/api/v1/episodes/{id}/images/**"),
            PathPatternRequestMatcher.pathPattern("/api/v1/images/grants"),
            PathPatternRequestMatcher.pathPattern("/api/v1/admin/images/grants"),
            PathPatternRequestMatcher.pathPattern("/api/v1/admin/titles/{id}/images/{kind}/{version}/{variant}"));

    /**
     * Admin operations are authorized by URL before argument resolution and validation run, so a
     * non-admin caller gets 403 even for an invalid body or a missing target.
     * Method-level {@code @PreAuthorize} remains the second layer.
     */
    static final RequestMatcher ADMIN_ENDPOINTS = new OrRequestMatcher(
            PathPatternRequestMatcher.pathPattern("/api/v1/admin/**"),
            PathPatternRequestMatcher.pathPattern("/hls/admin/**"));

    @Bean
    @Order(1)
    SecurityFilterChain publicEndpointSecurityFilterChain(
            HttpSecurity http,
            CorsConfigurationSource corsConfigurationSource
    ) throws Exception {
        applyStatelessDefaults(http, corsConfigurationSource);
        http.securityMatcher(PUBLIC_ENDPOINTS)
                .authorizeHttpRequests(authorize -> authorize.anyRequest().permitAll());
        return http.build();
    }

    @Bean
    @Order(2)
    SecurityFilterChain bearerSecurityFilterChain(
            HttpSecurity http,
            ApiAuthenticationEntryPoint authenticationEntryPoint,
            ApiAccessDeniedHandler accessDeniedHandler,
            AccessTokenAuthenticationConverter authenticationConverter,
            JwtDecoder decoder,
            CorsConfigurationSource corsConfigurationSource
    ) throws Exception {
        applyStatelessDefaults(http, corsConfigurationSource);
        var bearerProvider = new JwtAuthenticationProvider(decoder);
        bearerProvider.setJwtAuthenticationConverter(authenticationConverter);
        var adminProvider = new JwtAuthenticationProvider(decoder);
        adminProvider.setJwtAuthenticationConverter(authenticationConverter::convertAdmin);

        // MVC synthesizes HEAD and OPTIONS. Enforce the image methods after bearer authorization.
        http.addFilterAfter((request, response, chain) -> {
            var input = (jakarta.servlet.http.HttpServletRequest) request;
            if (Boolean.TRUE.equals(input.getAttribute(UNSUPPORTED_MULTIPART))) {
                var output = (jakarta.servlet.http.HttpServletResponse) response;
                output.setStatus(400);
                output.setContentType("application/json");
                mapper.writeValue(output.getOutputStream(), errors.create(org.springframework.http.HttpStatus
                        .BAD_REQUEST, "MALFORMED_REQUEST", "Unsupported multipart body", List.of()));
                return;
            }
            if (IMAGE_ENDPOINTS.matches(input)) {
                String allowed = PathPatternRequestMatcher.pathPattern("/api/v1/images/grants")
                        .matches(input) || PathPatternRequestMatcher.pathPattern("/api/v1/admin/images/grants")
                        .matches(input) ? "POST" : "GET";
                if (!allowed.equals(input.getMethod())) {
                    var output = (jakarta.servlet.http.HttpServletResponse) response;
                    output.setStatus(405);
                    output.setHeader("Allow", allowed);
                    return;
                }
                if (input.getContentType() != null
                        && input.getContentType().stripLeading().regionMatches(true, 0, "multipart/", 0, 10)) {
                    var output = (jakarta.servlet.http.HttpServletResponse) response;
                    output.setStatus(400);
                    output.setContentType("application/json");
                    mapper.writeValue(output.getOutputStream(), errors.create(org.springframework.http.HttpStatus
                            .BAD_REQUEST, "MALFORMED_REQUEST", "Unsupported multipart body", List.of()));
                    return;
                }
            }
            chain.doFilter(request, response);
        }, org.springframework.security.web.access.intercept.AuthorizationFilter.class);
        http.authorizeHttpRequests(authorize -> authorize
                        .requestMatchers(ADMIN_ENDPOINTS).hasRole("ADMIN")
                        .anyRequest().authenticated())
                .exceptionHandling(exceptions -> exceptions
                        .authenticationEntryPoint(authenticationEntryPoint)
                        .accessDeniedHandler(accessDeniedHandler))
                .oauth2ResourceServer(resourceServer -> resourceServer
                        .authenticationEntryPoint(authenticationEntryPoint)
                        .authenticationManagerResolver(request -> {
                            if (IMAGE_ENDPOINTS.matches(request)) {
                                long deadline = request.getAttribute(IMAGE_DEADLINE) instanceof Long end
                                        ? end : System.nanoTime() + 5_000_000_000L;
                                var images = new JwtAuthenticationProvider(decoder);
                                images.setJwtAuthenticationConverter(jwt ->
                                        authenticationConverter.convertImage(jwt, deadline));
                                return images::authenticate;
                            }
                            return ADMIN_ENDPOINTS.matches(request) ? adminProvider::authenticate
                                    : bearerProvider::authenticate;
                        }));
        return http.build();
    }

    @Bean
    CorsConfigurationSource corsConfigurationSource(CorsProperties properties) {
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOrigins(properties.allowedOrigins());
        configuration.setAllowedMethods(CORS_ALLOWED_METHODS);
        configuration.setAllowedHeaders(CORS_ALLOWED_HEADERS);
        configuration.setAllowCredentials(false);

        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        var artwork = new CorsConfiguration(configuration);
        artwork.setAllowedMethods(List.of(HttpMethod.POST.name()));
        artwork.setAllowedHeaders(java.util.stream.Stream.concat(
                CORS_ALLOWED_HEADERS.stream(), java.util.stream.Stream.of("Idempotency-Key")).toList());
        source.registerCorsConfiguration("/api/v1/admin/titles/*/images/poster", artwork);
        source.registerCorsConfiguration("/api/v1/admin/titles/*/images/backdrop", artwork);
        source.registerCorsConfiguration("/api/v1/**", configuration);
        source.registerCorsConfiguration("/hls/**", configuration);
        return source;
    }

    private void applyStatelessDefaults(
            HttpSecurity http,
            CorsConfigurationSource corsConfigurationSource
    ) throws Exception {
        http.addFilterBefore(new com.vodplatform.auth.security.AuthOriginFilter(origins, errors, mapper),
                        org.springframework.web.filter.CorsFilter.class)
                .cors(cors -> cors.configurationSource(corsConfigurationSource))
                // SECURITY.md: HSTS is deferred and remains an edge decision, on both chains.
                .headers(headers -> headers.httpStrictTransportSecurity(hsts -> hsts.disable()))
                .csrf(csrf -> csrf.disable())
                .requestCache(requestCache -> requestCache.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .formLogin(formLogin -> formLogin.disable())
                .httpBasic(httpBasic -> httpBasic.disable())
                .logout(logout -> logout.disable());
    }

    private static RequestMatcher get(String pattern) {
        return PathPatternRequestMatcher.pathPattern(HttpMethod.GET, pattern);
    }

}
