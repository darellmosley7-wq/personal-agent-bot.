package bot.personal.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

class AgentAccessibilityService : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: android.view.accessibility.AccessibilityEvent?) = Unit

    override fun onInterrupt() = Unit

    fun screen(): JSONObject {
        val root = rootInActiveWindow
        val payload = JSONObject()
        payload.put("package", root?.packageName?.toString() ?: "")
        val nodes = JSONArray()
        if (root != null) walk(root, nodes, 0)
        payload.put("nodes", nodes)
        return payload
    }

    fun launchApp(name: String): String? {
        val needle = name.trim().lowercase()
        if (needle.isEmpty()) return "Say which app to open."
        val main = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = packageManager.queryIntentActivities(main, 0)
        val match = apps.firstOrNull { info ->
            val label = info.loadLabel(packageManager).toString().lowercase()
            info.activityInfo.packageName.equals(needle, ignoreCase = true) || label == needle || label.contains(needle)
        } ?: return "I couldn't find an app named $name."
        val launch = packageManager.getLaunchIntentForPackage(match.activityInfo.packageName)
            ?: return "That app doesn't have a home screen."
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
        return null
    }

    fun tap(text: String?, x: Float?, y: Float?): String? {
        if (x != null && y != null) {
            gesture(x, y, x, y)
            return null
        }
        val query = text?.trim().orEmpty()
        if (query.isEmpty()) return "Say what to tap."
        val root = rootInActiveWindow ?: return "The screen isn't available."
        val node = find(root, query, clickable = true) ?: find(root, query, clickable = false)
        if (node == null) {
            root.recycle()
            return "Nothing on screen matches \"$query\"."
        }
        val clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK) ||
            node.parent?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
        root.recycle()
        return if (clicked) null else "That control didn't respond."
    }

    fun activePackage(): String {
        val root = rootInActiveWindow ?: return ""
        val name = root.packageName?.toString().orEmpty()
        root.recycle()
        return name
    }

    fun typeText(text: String, field: String?, allowPassword: Boolean): String? {
        val root = rootInActiveWindow ?: return "The screen isn't available."
        val node = if (!field.isNullOrBlank()) find(root, field, clickable = false) else null
        val target = node?.takeIf { it.isEditable } ?: firstEditable(root)
        if (target == null) {
            root.recycle()
            return "There's no text field on screen."
        }
        if (target.isPassword && !allowPassword) {
            root.recycle()
            return "password"
        }
        target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle()
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        val ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        root.recycle()
        return if (ok) null else "Couldn't type into that field."
    }

    fun scroll(down: Boolean) {
        val metrics = resources.displayMetrics
        val x = metrics.widthPixels / 2f
        val start = metrics.heightPixels * if (down) 0.72f else 0.32f
        val end = metrics.heightPixels * if (down) 0.32f else 0.72f
        gesture(x, start, x, end, 280)
    }

    fun press(key: String): String? {
        val action = when (key.lowercase()) {
            "back" -> GLOBAL_ACTION_BACK
            "home" -> GLOBAL_ACTION_HOME
            "recents" -> GLOBAL_ACTION_RECENTS
            else -> return "Use back, home, or recents."
        }
        return if (performGlobalAction(action)) null else "That key didn't work."
    }

    private fun gesture(x1: Float, y1: Float, x2: Float, y2: Float, duration: Long = 60) {
        val path = Path().apply {
            moveTo(x1, y1)
            if (x1 != x2 || y1 != y2) lineTo(x2, y2)
        }
        dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, duration)).build(), null, null)
    }

    private fun walk(node: AccessibilityNodeInfo, nodes: JSONArray, depth: Int) {
        try {
            if (depth <= 40 && nodes.length() < 80) {
                val text = node.text?.toString()?.trim().orEmpty()
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                if (text.isNotEmpty() || desc.isNotEmpty() || node.isClickable || node.isEditable) {
                    val bounds = Rect()
                    node.getBoundsInScreen(bounds)
                    nodes.put(
                        JSONObject()
                            .put("text", text.take(180))
                            .put("desc", desc.take(180))
                            .put("clickable", node.isClickable)
                            .put("editable", node.isEditable)
                            .put("password", node.isPassword)
                            .put("bounds", "${bounds.left},${bounds.top},${bounds.right},${bounds.bottom}"),
                    )
                }
                for (index in 0 until node.childCount) {
                    val child = node.getChild(index) ?: continue
                    walk(child, nodes, depth + 1)
                }
            }
        } finally {
            node.recycle()
        }
    }

    private fun find(node: AccessibilityNodeInfo, query: String, clickable: Boolean, depth: Int = 0): AccessibilityNodeInfo? {
        if (depth > 40) return null
        val text = node.text?.toString().orEmpty()
        val desc = node.contentDescription?.toString().orEmpty()
        val hit = text.contains(query, ignoreCase = true) || desc.contains(query, ignoreCase = true)
        if (hit && (!clickable || node.isClickable || node.isEditable)) return node
        for (index in 0 until node.childCount) {
            val child = node.getChild(index) ?: continue
            val found = find(child, query, clickable, depth + 1)
            if (found != null) return found
        }
        return null
    }

    private fun firstEditable(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isEditable) return node
        for (index in 0 until node.childCount) {
            val child = node.getChild(index) ?: continue
            val found = firstEditable(child)
            if (found != null) return found
        }
        return null
    }

    companion object {
        @Volatile
        var instance: AgentAccessibilityService? = null
            private set

        fun enabled(context: android.content.Context): Boolean {
            val enabled = android.provider.Settings.Secure.getString(
                context.contentResolver,
                android.provider.Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            ) ?: return false
            val expected = android.content.ComponentName(context, AgentAccessibilityService::class.java).flattenToString()
            return enabled.split(':').any { it.equals(expected, ignoreCase = true) }
        }
    }
}
