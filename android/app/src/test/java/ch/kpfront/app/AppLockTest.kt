package ch.kpfront.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLockTest {
    @Test fun `a look at another app does not lock, a minute away or a new start does`() {
        assertTrue(AppLock.mayOpen(1_000, 60_000))
        assertFalse(AppLock.mayOpen(1_000, 61_000))
        assertFalse(AppLock.mayOpen(null, 5))
    }
}
