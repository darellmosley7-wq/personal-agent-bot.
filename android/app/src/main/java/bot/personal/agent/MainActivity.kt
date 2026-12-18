package bot.personal.agent

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText

class MainActivity : AppCompatActivity() {
    private var webView: WebView? = null
    private var uploadCallback: ValueCallback<Array<Uri>>? = null
    private var afterBattery: (() -> Unit)? = null
    private var phoneStatus: TextView? = null
    private var phoneToggle: MaterialButton? = null
    private val reminders = Handler(Looper.getMainLooper())
    private val reminderTick = object : Runnable {
        override fun run() {
            if (!PhoneControlService.running) {
                Thread { ReminderPoller.poll(this@MainActivity) }.start()
            }
            reminders.postDelayed(this, 20_000)
        }
    }

    private var pendingPhoneStart = false

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        if (pendingPhoneStart) {
            pendingPhoneStart = false
            if (grants[Manifest.permission.POST_NOTIFICATIONS] == true) PhoneControlService.start(this)
            else Toast.makeText(this, R.string.phone_notifications, Toast.LENGTH_LONG).show()
            refreshPhoneDialog()
            return@registerForActivityResult
        }
        afterPermissions()
    }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            notifyPage("denied")
            return@registerForActivityResult
        }
        val mic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        LookListenService.start(this, result.resultCode, data, mic)
        notifyPage("started")
    }

    private val batteryLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) {
        val next = afterBattery
        afterBattery = null
        next?.invoke()
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = uploadCallback
        uploadCallback = null
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        callback?.onReceiveValue(uris)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val web = webView
                if (web != null && web.canGoBack()) web.goBack() else finish()
            }
        })
        if (ServerSettings.get(this).isEmpty()) showSetup() else showWeb(savedInstanceState)
    }

    override fun onStart() {
        super.onStart()
        LookListenHub.onState = { state -> runOnUiThread { notifyPage(state) } }
        PhoneControlService.onPrompt = { id, summary ->
            runOnUiThread { if (!isFinishing) promptPhone(id, summary) }
        }
        reminders.post(reminderTick)
    }

    override fun onResume() {
        super.onResume()
        notifyPage(LookListenHub.state)
        refreshPhoneDialog()
    }

    override fun onStop() {
        reminders.removeCallbacks(reminderTick)
        if (LookListenHub.onState != null) LookListenHub.onState = null
        if (PhoneControlService.onPrompt != null) PhoneControlService.onPrompt = null
        super.onStop()
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView?.saveState(outState)
    }

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menuInflater.inflate(R.menu.main, menu)
        return true
    }

    override fun onPrepareOptionsMenu(menu: Menu): Boolean {
        val running = LookListenHub.state == "running" || LookListenHub.state == "paused"
        menu.findItem(R.id.action_look_listen)?.title = getString(if (running) R.string.menu_look_stop else R.string.menu_look)
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        when (item.itemId) {
            R.id.action_server -> {
                editServerUrl()
                return true
            }
            R.id.action_phone -> {
                showPhoneControl()
                return true
            }
            R.id.action_look_listen -> {
                val running = LookListenHub.state == "running" || LookListenHub.state == "paused"
                if (running) LookListenService.stop(this) else beginLookListen()
                return true
            }
            R.id.action_battery -> {
                openBatterySettings()
                return true
            }
        }
        return super.onOptionsItemSelected(item)
    }

    fun beginLookListen() {
        if (LookListenHub.state == "running" || LookListenHub.state == "paused") {
            notifyPage(LookListenHub.state)
            return
        }
        val prefs = getSharedPreferences(ServerSettings.PREFS, MODE_PRIVATE)
        if (!prefs.getBoolean("capture_explained", false)) {
            AlertDialog.Builder(this)
                .setTitle(R.string.explain_title)
                .setMessage(R.string.explain_body)
                .setPositiveButton(R.string.explain_continue) { _, _ ->
                    prefs.edit().putBoolean("capture_explained", true).apply()
                    requestCapturePermissions()
                }
                .setNegativeButton(R.string.cancel) { _, _ -> notifyPage("denied") }
                .show()
            return
        }
        requestCapturePermissions()
    }

    private fun requestCapturePermissions() {
        val needed = mutableListOf<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            needed += Manifest.permission.POST_NOTIFICATIONS
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed += Manifest.permission.RECORD_AUDIO
        }
        if (needed.isNotEmpty()) {
            permissionLauncher.launch(needed.toTypedArray())
            return
        }
        afterPermissions()
    }

    private fun afterPermissions() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notifyPage("denied")
            Toast.makeText(this, R.string.notifications_required, Toast.LENGTH_LONG).show()
            return
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Toast.makeText(this, R.string.mic_off, Toast.LENGTH_SHORT).show()
        }
        maybeBatteryThenProject()
    }

    private fun maybeBatteryThenProject() {
        val power = getSystemService(PowerManager::class.java)
        val prefs = getSharedPreferences(ServerSettings.PREFS, MODE_PRIVATE)
        if (power.isIgnoringBatteryOptimizations(packageName) || prefs.getBoolean("battery_asked", false)) {
            launchProjection()
            return
        }
        prefs.edit().putBoolean("battery_asked", true).apply()
        AlertDialog.Builder(this)
            .setTitle(R.string.battery_title)
            .setMessage(R.string.battery_message)
            .setPositiveButton(R.string.battery_allow) { _, _ ->
                afterBattery = { launchProjection() }
                try {
                    batteryLauncher.launch(
                        Intent(
                            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:$packageName"),
                        ),
                    )
                } catch (_: ActivityNotFoundException) {
                    afterBattery = null
                    launchProjection()
                }
            }
            .setNegativeButton(R.string.not_now) { _, _ -> launchProjection() }
            .show()
    }

    private fun launchProjection() {
        val manager = getSystemService(MediaProjectionManager::class.java)
        projectionLauncher.launch(manager.createScreenCaptureIntent())
    }

    private fun showPhoneControl() {
        val view = layoutInflater.inflate(R.layout.dialog_phone, null)
        val status = view.findViewById<TextView>(R.id.phone_status)
        val toggle = view.findViewById<MaterialButton>(R.id.phone_toggle)
        phoneStatus = status
        phoneToggle = toggle
        refreshPhoneDialog()
        view.findViewById<MaterialButton>(R.id.phone_accessibility).setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        toggle.setOnClickListener {
            when {
                !PhoneControlService.running -> startPhoneControl()
                PhoneControlService.haltedPublic -> PhoneControlService.resume(this)
                else -> PhoneControlService.stop(this)
            }
            toggle.postDelayed({ refreshPhoneDialog() }, 300)
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.phone_title)
            .setView(view)
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    private fun refreshPhoneDialog() {
        val status = phoneStatus ?: return
        val access = getString(if (AgentAccessibilityService.enabled(this)) R.string.phone_access_on else R.string.phone_access_off)
        val control = when {
            !PhoneControlService.running -> getString(R.string.phone_control_off)
            PhoneControlService.haltedPublic -> getString(R.string.phone_control_stopped)
            else -> getString(R.string.phone_control_on)
        }
        status.text = "$access\n$control"
        phoneToggle?.text = when {
            !PhoneControlService.running -> getString(R.string.phone_start)
            PhoneControlService.haltedPublic -> getString(R.string.phone_resume)
            else -> getString(R.string.phone_stop)
        }
    }

    private fun startPhoneControl() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            pendingPhoneStart = true
            permissionLauncher.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS))
            return
        }
        PhoneControlService.start(this)
    }

    private fun promptPhone(id: Int, summary: String) {
        AlertDialog.Builder(this)
            .setTitle(R.string.phone_confirm_title)
            .setMessage(summary)
            .setPositiveButton(R.string.phone_confirm) { _, _ -> PhoneControlService.confirm(this, id) }
            .setNegativeButton(R.string.phone_deny) { _, _ -> PhoneControlService.deny(this, id) }
            .show()
    }

    private fun openBatterySettings() {
        val intent = Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:$packageName"),
        )
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, R.string.battery_message, Toast.LENGTH_LONG).show()
        }
    }

    private fun showSetup() {
        setContentView(R.layout.activity_setup)
        webView = null
        applyInsets(findViewById(R.id.root))
        val input = findViewById<TextInputEditText>(R.id.server_url)
        val error = findViewById<TextView>(R.id.setup_error)
        input.setText(ServerSettings.get(this))
        findViewById<MaterialButton>(R.id.continue_button).setOnClickListener {
            val normalized = ServerSettings.normalize(input.text?.toString().orEmpty())
            if (normalized == null) {
                error.text = getString(R.string.url_invalid)
                return@setOnClickListener
            }
            ServerSettings.set(this, normalized)
            showWeb(null)
        }
    }

    private fun editServerUrl() {
        val view = layoutInflater.inflate(R.layout.dialog_url, null)
        val input = view.findViewById<TextInputEditText>(R.id.dialog_url)
        input.setText(ServerSettings.get(this))
        AlertDialog.Builder(this)
            .setTitle(R.string.server_url)
            .setMessage(R.string.server_url_help)
            .setView(view)
            .setPositiveButton(R.string.save) { _, _ ->
                val normalized = ServerSettings.normalize(input.text?.toString().orEmpty())
                if (normalized == null) {
                    Toast.makeText(this, R.string.url_invalid, Toast.LENGTH_LONG).show()
                    return@setPositiveButton
                }
                ServerSettings.set(this, normalized)
                if (webView == null) showWeb(null) else {
                    findViewById<View>(R.id.offline)?.visibility = View.GONE
                    webView?.visibility = View.VISIBLE
                    webView?.loadUrl(normalized)
                }
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(savedInstanceState: Bundle?) {
        setContentView(R.layout.activity_main)
        val toolbar = findViewById<MaterialToolbar>(R.id.toolbar)
        setSupportActionBar(toolbar)
        applyInsets(findViewById(R.id.root))
        val web = findViewById<WebView>(R.id.web)
        val offline = findViewById<View>(R.id.offline)
        val offlineMessage = findViewById<TextView>(R.id.offline_message)
        webView = web
        findViewById<View>(R.id.retry).setOnClickListener {
            offline.visibility = View.GONE
            web.visibility = View.VISIBLE
            web.loadUrl(ServerSettings.get(this))
        }
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(web, true)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.databaseEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.settings.loadsImagesAutomatically = true
        web.settings.useWideViewPort = true
        web.settings.loadWithOverviewMode = true
        web.settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        web.settings.userAgentString = web.settings.userAgentString + " PersonalAgentAndroid"
        web.addJavascriptInterface(AgentBridge(this), "PersonalAgent")
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                uploadCallback?.onReceiveValue(null)
                uploadCallback = filePathCallback
                val intent = try {
                    fileChooserParams?.createIntent()
                } catch (_: ActivityNotFoundException) {
                    null
                }
                if (intent == null) {
                    uploadCallback = null
                    return false
                }
                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    uploadCallback = null
                    false
                }
            }
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val target = request.url
                val scheme = target.scheme?.lowercase()
                if (scheme != "http" && scheme != "https") {
                    openExternal(target)
                    return true
                }
                val allowed = Uri.parse(ServerSettings.get(this@MainActivity)).host
                if (allowed != null && target.host.equals(allowed, ignoreCase = true)) return false
                openExternal(target)
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                notifyPage(LookListenHub.state)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                offlineMessage.text = getString(R.string.offline_message)
                web.visibility = View.GONE
                offline.visibility = View.VISIBLE
            }

            override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
                handler.cancel()
                offlineMessage.text = getString(R.string.ssl_error)
                web.visibility = View.GONE
                offline.visibility = View.VISIBLE
            }
        }
        val url = ServerSettings.get(this)
        if (savedInstanceState != null) web.restoreState(savedInstanceState) else web.loadUrl(url)
    }

    private fun openExternal(target: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, target))
        } catch (_: ActivityNotFoundException) {
        }
    }

    private fun applyInsets(root: View) {
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    private fun notifyPage(event: String) {
        val safe = event.filter { it.isLetter() }
        if (safe.isEmpty()) return
        webView?.evaluateJavascript(
            "window.personalAgentLookListenEvent && window.personalAgentLookListenEvent('$safe')",
            null,
        )
    }
}
