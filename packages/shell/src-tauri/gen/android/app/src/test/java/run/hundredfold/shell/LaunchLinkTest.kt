package run.hundredfold.shell

import android.content.Intent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LaunchLinkTest {
  @Test
  fun aFirstLaunchKeepsItsLink() {
    assertFalse(isReplayedLaunch(false, 0))
    assertFalse(isReplayedLaunch(false, Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  @Test
  fun aRecreatedActivityDoesNotFollowItsLinkAgain() {
    assertTrue(isReplayedLaunch(true, 0))
  }

  @Test
  fun aLaunchFromRecentsDoesNotFollowItsLinkAgain() {
    val flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY
    assertTrue(isReplayedLaunch(false, flags))
  }
}
