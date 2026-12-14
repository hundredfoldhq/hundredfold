package run.hundredfold.shell

import org.junit.Assert.assertEquals
import org.junit.Test

class SystemInsetsTest {
    @Test
    fun padsAboveThreeButtonNavigationAtTheBottom() {
        assertEquals(
            Edges(0, 0, 0, 126),
            contentPadding(systemBars = Edges(0, 0, 0, 126), ime = Edges.NONE),
        )
    }

    @Test
    fun padsAboveTheGestureHandle() {
        assertEquals(
            Edges(0, 0, 0, 63),
            contentPadding(systemBars = Edges(0, 0, 0, 63), ime = Edges.NONE),
        )
    }

    @Test
    fun padsTheSideWhereLandscapeNavigationSits() {
        assertEquals(
            Edges(0, 0, 126, 0),
            contentPadding(systemBars = Edges(0, 0, 126, 0), ime = Edges.NONE),
        )
    }

    @Test
    fun theKeyboardReplacesTheBarAtTheBottomInsteadOfAddingToIt() {
        // The keyboard inset runs from the screen bottom, so it already covers the bar.
        assertEquals(
            Edges(0, 0, 0, 1020),
            contentPadding(systemBars = Edges(0, 0, 0, 126), ime = Edges(0, 0, 0, 1020)),
        )
    }

    @Test
    fun theBarStillWinsWhileTheKeyboardIsShorterThanIt() {
        assertEquals(
            Edges(0, 0, 0, 126),
            contentPadding(systemBars = Edges(0, 0, 0, 126), ime = Edges(0, 0, 0, 40)),
        )
    }

    @Test
    fun keepsTheStatusBarAndCutoutAtTheTop() {
        assertEquals(
            Edges(0, 129, 0, 126),
            contentPadding(systemBars = Edges(0, 129, 0, 126), ime = Edges(0, 0, 0, 40)),
        )
    }
}
