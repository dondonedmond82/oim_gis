package org.oimgis;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class AuthTest {
    @Test
    void passwordsAreHashedWithTheirOwnSalt() {
        String one = Auth.hash("a long passphrase"), two = Auth.hash("a long passphrase");
        assertNotEquals(one, two);
        assertFalse(one.contains("passphrase"));
        assertTrue(Auth.verify("a long passphrase", one));
        assertFalse(Auth.verify("a long passphrasE", one));
        assertFalse(Auth.verify("", one));
    }

    @Test
    void weakPasswordsAreRefused() {
        for (String weak : List.of("admin", "short", "aaaaaaaaaaaa", "kofi-12345678")) {
            assertThrows(ApiException.class, () -> Auth.checkPassword(weak, "kofi"), weak);
        }
        assertDoesNotThrow(() -> Auth.checkPassword("forêt-pluie-2026", "kofi"));
    }

    @Test
    void aRightBringsThePageItNeeds() {
        assertEquals(Set.of("validate_lots", "view_trace"), Auth.complete(List.of("validate_lots")));
        assertThrows(ApiException.class, () -> Auth.complete(List.of("everything")));
    }

    @Test
    void peopleAreComparedByUserName() {
        assertTrue(Trace.samePerson("Awa Test (awa)", "Awa Married-Name (awa)"));
        assertFalse(Trace.samePerson("Awa Test (awa)", "Awa Test (awa2)"));
        assertTrue(Trace.samePerson("awa  test", "Awa Test (awa)"), "a lot older than the accounts");
    }
}
