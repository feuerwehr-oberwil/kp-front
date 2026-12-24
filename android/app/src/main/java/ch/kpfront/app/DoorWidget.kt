// The home-screen widget: the ways into the app the launcher shortcuts have (res/xml/shortcuts.xml),
// always visible. It shows no data, so nothing of an Einsatz stands on an unlocked screen.
package ch.kpfront.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.RemoteViews

class DoorWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, R.layout.door_widget)
        views.setOnClickPendingIntent(R.id.door_app, open(context, null))
        views.setOnClickPendingIntent(R.id.door_einsatz, open(context, "einsatz"))
        views.setOnClickPendingIntent(R.id.door_karte, open(context, "karte"))
        manager.updateAppWidget(ids, views)
    }

    /** The same intents as the shortcuts; the page knows them (src/lib/native/shortcuts.ts). */
    private fun open(context: Context, target: String?): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (target == null) intent.setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        else intent.setAction(Intent.ACTION_VIEW).setData(Uri.parse("ch.kpfront.app://shortcut/$target"))
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
