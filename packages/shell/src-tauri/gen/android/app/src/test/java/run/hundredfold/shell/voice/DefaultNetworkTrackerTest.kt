package run.hundredfold.shell.voice

import org.junit.Assert.assertEquals
import org.junit.Test

class DefaultNetworkTrackerTest {
    private val reports = mutableListOf<Boolean>()
    private val tracker = DefaultNetworkTracker { reports.add(it) }

    @Test
    fun theFirstCallbackOnlySaysWhichNetworkIsThere() {
        tracker.available("wifi")
        assertEquals(emptyList<Boolean>(), reports)
    }

    @Test
    fun aNewNetworkIsAvailableAndLosingTheDefaultIsALoss() {
        tracker.available("wifi")
        tracker.lost("wifi")
        tracker.available("cell")
        assertEquals(listOf(false, true), reports)
    }

    @Test
    fun aHandOverIsNotAnOutageWhateverTheOrderOfTheCallbacks() {
        tracker.available("wifi")
        // The new network first, then the old one goes: the default never went away.
        tracker.available("cell")
        tracker.lost("wifi")
        assertEquals(listOf(true), reports)
    }

    @Test
    fun aNetworkThatWasNeverTheDefaultIsNotReportedLostTwice() {
        tracker.available("wifi")
        tracker.lost("cell")
        tracker.lost("wifi")
        tracker.lost("wifi")
        assertEquals(listOf(false), reports)
    }

    @Test
    fun theFirstNetworkAfterStartingWithNoneIsNews() {
        val none = mutableListOf<Boolean>()
        val offline = DefaultNetworkTracker(networkPresent = false) { none.add(it) }
        offline.available("wifi")
        assertEquals(listOf(true), none)
    }
}
