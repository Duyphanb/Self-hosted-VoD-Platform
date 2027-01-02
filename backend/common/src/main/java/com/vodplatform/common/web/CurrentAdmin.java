package com.vodplatform.common.web;

import com.vodplatform.auth.security.AccessTokenAuthenticationConverter.AdminSession;
import com.vodplatform.auth.security.AuthStateUnavailableException;
import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.shared.error.ApiException;
import java.util.UUID;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.Authentication;

/** Recheck and hold the current actor through commit, including after slow media reads or lock waits. */
public final class CurrentAdmin {
    private CurrentAdmin() {}

    public static UUID require(JdbcTemplate jdbc, Authentication actor) {
        if (!(actor.getPrincipal() instanceof AuthenticatedUserPrincipal principal)
                || !(actor.getDetails() instanceof AdminSession session)) {
            throw unauthorized();
        }
        UUID user = principal.userId();
        try {
            if (jdbc.queryForList("""
                    SELECT u.id FROM users u JOIN auth_sessions s ON s.user_id=u.id
                    WHERE u.id=? AND u.status='ACTIVE' AND u.auth_epoch=? AND s.id=?
                      AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    FOR SHARE OF u, s
                    """, UUID.class, user, session.epoch(), session.id()).isEmpty()) {
                throw unauthorized();
            }
            if (jdbc.queryForList("""
                    SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id=ur.role_id
                    WHERE ur.user_id=? AND r.name='ROLE_ADMIN' FOR SHARE OF ur, r
                    """, UUID.class, user).isEmpty()) {
                throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN", "Access denied");
            }
            return user;
        } catch (DataAccessException failure) {
            throw new AuthStateUnavailableException(failure);
        }
    }

    private static ApiException unauthorized() {
        return new ApiException(HttpStatus.UNAUTHORIZED, "UNAUTHORIZED", "Authentication required");
    }
}
