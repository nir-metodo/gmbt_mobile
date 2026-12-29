package com.gambot.callui

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Foreground service (type "microphone") that is up for as long as a SIP call is in progress.
 *
 * Why: the call's audio runs inside the app process (react-native-webrtc). On Android 14+ a process that is in the background or on a locked
 * screen can have its microphone muted / its network throttled / be killed by the system or the vendor's battery manager in the middle of a
 * call. A foreground service of type microphone, with its ongoing notification, is the sanctioned way to say "a call is live".
 * (Not "phoneCall": that type needs a ConnectionService / self-managed call, which this app does not have.)
 *
 * The JS side starts it when a call is connected and stops it when the call ends (services/sip/callForeground.ts). Starting it can fail
 * (microphone permission not granted, or Android refuses a start from the background) - that is reported back as a string and the call
 * simply goes on without the service; nothing here may ever take a call down.
 */
class CallForegroundService : Service() {

  private val handler = Handler(Looper.getMainLooper())
  private val safetyStop = Runnable { stopSelfSafely() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val label = intent?.getStringExtra(EXTRA_LABEL) ?: ""
    return try {
      val notification = buildNotification(label)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
      running = true
      // A call that never reports its end must not leave the notification (and the service) up forever.
      handler.removeCallbacks(safetyStop)
      handler.postDelayed(safetyStop, MAX_CALL_MS)
      START_NOT_STICKY
    } catch (e: Exception) {
      // SecurityException (microphone permission missing) / ForegroundServiceStartNotAllowedException (started from the background).
      Log.e(TAG, "startForeground failed: ${e.javaClass.simpleName}: ${e.message}")
      stopSelfSafely()
      START_NOT_STICKY
    }
  }

  override fun onDestroy() {
    running = false
    handler.removeCallbacks(safetyStop)
    super.onDestroy()
  }

  private fun smallIcon(): Int {
    val id = resources.getIdentifier("notification_icon", "drawable", packageName)
    return if (id != 0) id else applicationInfo.icon
  }

  private fun buildNotification(label: String): Notification {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL_ID) == null) {
      val ch = NotificationChannel(CHANNEL_ID, CallUi.tr("שיחה פעילה", "Active call"), NotificationManager.IMPORTANCE_LOW)
      ch.description = CallUi.tr("מוצגת בזמן שיחה כדי שהשיחה תמשיך גם ברקע ובמסך נעול", "Shown during a call so it keeps going in the background and on a locked screen")
      ch.setShowBadge(false)
      ch.setSound(null, null)
      ch.enableVibration(false)
      nm.createNotificationChannel(ch)
    }

    val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    }
    val contentIntent = if (launch != null) {
      PendingIntent.getActivity(this, 9101, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    } else null

    val builder = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon())
      .setContentTitle(CallUi.tr("שיחה פעילה", "Call in progress"))
      .setContentText(if (label.isNotBlank()) label else CallUi.tr("הקש כדי לחזור לשיחה", "Tap to return to the call"))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(true)
      .setUsesChronometer(true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
    }
    if (contentIntent != null) builder.setContentIntent(contentIntent)
    return builder.build()
  }

  private fun stopSelfSafely() {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(STOP_FOREGROUND_REMOVE)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(true)
      }
    } catch (_: Exception) {}
    stopSelf()
  }

  companion object {
    private const val TAG = "GambotCallFgs"
    private const val CHANNEL_ID = "gambot_active_call_v1"
    private const val NOTIFICATION_ID = 7711
    private const val EXTRA_LABEL = "label"
    private const val MAX_CALL_MS = 4L * 60L * 60L * 1000L

    @Volatile
    var running = false

    /** Starts the service. null = started (or already running); otherwise a short reason why it could not be started. Never throws. */
    fun start(ctx: Context, label: String?): String? {
      if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        return "record_audio_not_granted"
      }
      return try {
        val intent = Intent(ctx, CallForegroundService::class.java).putExtra(EXTRA_LABEL, label ?: "")
        ContextCompat.startForegroundService(ctx, intent)
        null
      } catch (e: Exception) {
        Log.e(TAG, "start failed: ${e.javaClass.simpleName}: ${e.message}")
        e.javaClass.simpleName + ": " + (e.message ?: "")
      }
    }

    fun stop(ctx: Context) {
      try {
        ctx.stopService(Intent(ctx, CallForegroundService::class.java))
      } catch (_: Exception) {}
      running = false
    }
  }
}
