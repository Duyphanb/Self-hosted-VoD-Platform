package com.vodplatform.common.web;

import com.vodplatform.shared.error.ApiErrorFactory;

import jakarta.servlet.MultipartConfigElement;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;
import org.springframework.transaction.PlatformTransactionManager;

import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

@Configuration(proxyBeanMethods = false)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
class UploadAdmissionConfiguration {

    @FunctionalInterface
    interface Ticker extends java.util.function.LongSupplier {}

    @Bean(defaultCandidate = false)
    ThreadPoolTaskScheduler uploadLedgerScheduler() {
        var scheduler = new ThreadPoolTaskScheduler();
        scheduler.setThreadNamePrefix("upload-ledger-");
        return scheduler;
    }

    @Bean
    Ticker uploadTicker() {
        return System::nanoTime;
    }

    @Bean
    UploadReservations.Space uploadSpace(MultipartConfigElement multipart) {
        // The multipart bean prepares and sweeps the dedicated spool before registration.
        Path path = Path.of(multipart.getLocation());
        return new UploadReservations.Space() {
            @Override
            public long total() throws IOException {
                return Files.getFileStore(path).getTotalSpace();
            }

            @Override
            public long free() throws IOException {
                return Files.getFileStore(path).getUsableSpace();
            }
        };
    }

    @Bean
    UploadReservations uploadReservations(JdbcTemplate jdbc, PlatformTransactionManager manager,
            com.vodplatform.catalog.service.EpisodeAdminService episodes,
            UploadReservations.Space space, @Value("${disk.headroom-mb}") long headroomMb, Ticker ticker) {
        return new UploadReservations(new UploadLedger(jdbc, manager, episodes), space, headroomMb, ticker);
    }

    record ArtworkRegistration(ArtworkServlet servlet, MultipartConfigElement config)
            implements org.springframework.boot.web.servlet.ServletContextInitializer {
        @Override
        public void onStartup(jakarta.servlet.ServletContext context) {
            var registration = context.addServlet(ArtworkServlet.NAME, servlet);
            registration.setMultipartConfig(config);
            registration.setLoadOnStartup(1);
        }
    }

    @Bean
    ArtworkRegistration artworkRegistration(ImageJobs jobs, MultipartConfigElement multipart, ObjectMapper mapper,
                                              ApiErrorFactory errors) {
        var config = ArtworkMultipart.config(multipart);
        return new ArtworkRegistration(new ArtworkServlet(jobs, mapper, config, errors), config);
    }

    @Bean
    FilterRegistrationBean<UploadAdmissionFilter> uploadAdmissionFilter(UploadReservations reservations,
            MultipartConfigElement multipart, ApiErrorFactory errors, ObjectMapper mapper,
            ArtworkRegistration artwork) {
        var filter = new UploadAdmissionFilter(reservations, multipart.getMaxRequestSize(), errors, mapper,
                artwork.servlet());
        var registration = new FilterRegistrationBean<>(filter);
        registration.setName("uploadAdmissionFilter");
        registration.setOrder(0); // Boot's security filter chain runs at -100.
        return registration;
    }
}
