package run.hundredfold.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PageThemeTest {
    @Test
    fun readsTheQuotedThemeNameFromEvaluateJavascript() {
        assertEquals(PageTheme.LIGHT, pageTheme("\"light\""))
        assertEquals(PageTheme.DARK, pageTheme("\"dark\""))
    }

    @Test
    fun knowsNothingUntilThePageHasSetATheme() {
        assertNull(pageTheme(null))
        assertNull(pageTheme("null"))
        assertNull(pageTheme("\"\""))
    }

    @Test
    fun anythingElseIsTheDefaultDarkTheme() {
        assertEquals(PageTheme.DARK, pageTheme("\"system\""))
    }

    @Test
    fun lightBackdropNeedsDarkBarIcons() {
        assertEquals(true, PageTheme.LIGHT.lightBars)
        assertEquals(false, PageTheme.DARK.lightBars)
    }
}
