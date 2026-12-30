package run.hundredfold.shell

import android.content.Intent

/**
 * Whether the intent an activity is being created with is one it was started with before: an activity recreated,
 * or reopened from recents, is given its first intent again, and a link in it has been followed already.
 */
fun isReplayedLaunch(hasSavedState: Boolean, intentFlags: Int): Boolean =
  hasSavedState || intentFlags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
