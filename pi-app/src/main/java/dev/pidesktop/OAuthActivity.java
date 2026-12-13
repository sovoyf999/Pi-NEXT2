package dev.pidesktop;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * 应用内 OAuth 登录页：不把用户踢到系统浏览器，返回时主界面和登录流程都还在。
 */
public class OAuthActivity extends Activity {
    private WebView web;
    private EditText codeInput;
    private TextView status;
    private String startUrl;
    private boolean sent;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        startUrl = getIntent() == null ? null : getIntent().getStringExtra("url");
        if (startUrl == null || startUrl.length() == 0) {
            finish();
            return;
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(31, 30, 29));

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(6), dp(8), dp(6), dp(8));
        bar.setBackgroundColor(Color.rgb(38, 38, 36));

        Button back = new Button(this);
        back.setText("‹");
        back.setTextSize(22);
        back.setBackgroundColor(Color.TRANSPARENT);
        back.setTextColor(Color.rgb(236, 233, 225));
        back.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });
        bar.addView(back, new LinearLayout.LayoutParams(dp(48), dp(44)));

        TextView title = new TextView(this);
        title.setText("登录");
        title.setTextColor(Color.rgb(236, 233, 225));
        title.setTextSize(16);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(0, dp(44), 1);
        bar.addView(title, tl);

        Button external = new Button(this);
        external.setText("浏览器");
        external.setTextSize(11);
        external.setBackgroundColor(Color.TRANSPARENT);
        external.setTextColor(Color.rgb(170, 165, 155));
        external.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openExternal(startUrl);
            }
        });
        bar.addView(external, new LinearLayout.LayoutParams(dp(72), dp(44)));
        root.addView(bar);

        status = new TextView(this);
        status.setTextColor(Color.rgb(170, 165, 155));
        status.setTextSize(12);
        status.setPadding(dp(14), dp(8), dp(14), dp(4));
        status.setText("在下面完成登录。登录成功会自动回填；如果页面显示授权码，复制后点“提交授权码”。");
        root.addView(status);

        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(31, 30, 29));
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        try { ws.setUserAgentString(WebSettings.getDefaultUserAgent(this)); } catch (Throwable ignored) { }
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request == null ? null : request.getUrl();
                if (uri == null) return false;
                String url = uri.toString();
                if (isCallback(url)) {
                    submit(url);
                    return true;
                }
                return false;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (isCallback(url)) {
                    submit(url);
                    return true;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url == null || !url.contains("platform.claude.com/oauth/code/callback")) return;
                try {
                    Uri uri = Uri.parse(url);
                    String code = uri.getQueryParameter("code");
                    String state = uri.getQueryParameter("state");
                    if (code != null && code.length() > 0) {
                        submit(state == null || state.length() == 0 ? code : code + "#" + state);
                        return;
                    }
                } catch (Throwable ignored) {
                }
                web.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        extractAuthCode();
                    }
                }, 600);
                web.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        extractAuthCode();
                    }
                }, 2200);
            }
        });
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        LinearLayout bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setPadding(dp(10), dp(6), dp(10), dp(12));
        bottom.setBackgroundColor(Color.rgb(38, 38, 36));

        codeInput = new EditText(this);
        codeInput.setHint("授权码，或最终回调地址");
        codeInput.setTextColor(Color.rgb(236, 233, 225));
        codeInput.setHintTextColor(Color.rgb(127, 122, 112));
        codeInput.setTextSize(13);
        codeInput.setSingleLine(false);
        codeInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        codeInput.setBackgroundColor(Color.rgb(31, 30, 29));
        codeInput.setPadding(dp(10), dp(8), dp(10), dp(8));
        bottom.addView(codeInput, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(72)));

        Button submitBtn = new Button(this);
        submitBtn.setText("提交授权码");
        submitBtn.setTextSize(13);
        submitBtn.setTextColor(Color.WHITE);
        submitBtn.setBackgroundColor(Color.rgb(217, 119, 87));
        submitBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String t = codeInput.getText().toString().trim();
                if (t.length() == 0) {
                    Toast.makeText(OAuthActivity.this, "先粘贴授权码或回调地址", Toast.LENGTH_SHORT).show();
                    return;
                }
                submit(t);
            }
        });
        LinearLayout.LayoutParams bl = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(44));
        bl.topMargin = dp(6);
        bottom.addView(submitBtn, bl);
        root.addView(bottom);

        setContentView(root);
        boolean localHttp = startUrl.startsWith("http://127.0.0.1")
                || startUrl.startsWith("http://localhost") || startUrl.startsWith("http://[::1]");
        if (startUrl.startsWith("https://") || localHttp) {
            web.loadUrl(startUrl);
        } else {
            Toast.makeText(this, "登录地址必须是 https（本机回环除外）", Toast.LENGTH_SHORT).show();
            finish();
        }
    }

    private boolean isCallback(String url) {
        if (url == null) return false;
        try {
            Uri u = Uri.parse(url);
            String scheme = u.getScheme();
            if (scheme != null && scheme.equalsIgnoreCase("dev.pidesktop")) return true;
            String host = u.getHost();
            if (host == null) return false;
            host = host.toLowerCase(java.util.Locale.ROOT);
            // Only loopback hosts may hand the code back through the WebView;
            // a random page containing "oauth2callback" must not be trusted.
            return host.equals("127.0.0.1") || host.equals("localhost") || host.equals("::1");
        } catch (Throwable t) {
            return false;
        }
    }

    private void extractAuthCode() {
        if (web == null) return;
        String js = "(function(){" +
                "var t=(document.body&&document.body.innerText)||'';" +
                "var m=t.match(/[A-Za-z0-9_-]{16,}#[A-Za-z0-9_-]{16,}/);" +
                "if(!m){var c=document.querySelector('code');if(c&&c.textContent&&c.textContent.indexOf('#')>0)m=[c.textContent.trim()];}" +
                "if(!m){var ins=document.querySelectorAll('input');for(var i=0;i<ins.length;i++){if(ins[i].value&&ins[i].value.indexOf('#')>0){m=[ins[i].value.trim()];break;}}}" +
                "return m?m[0]:'';})()";
        web.evaluateJavascript(js, new android.webkit.ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (value == null) return;
                String code = value;
                if (code.startsWith("\"") && code.endsWith("\"") && code.length() > 2) {
                    code = code.substring(1, code.length() - 1);
                }
                code = code.replace("\\u003d", "=").replace("\\n", "").trim();
                if (code.length() > 0 && code.contains("#")) {
                    codeInput.setText(code);
                    submit(code);
                }
            }
        });
    }

    private void submit(String text) {
        if (sent) return;
        sent = true;
        status.setText("已提交，正在完成登录…");
        codeInput.setText(text);
        PiService.sendAuthInputStatic(text);
        Toast.makeText(this, "已提交授权信息", Toast.LENGTH_SHORT).show();
        web.postDelayed(new Runnable() {
            @Override
            public void run() {
                finish();
            }
        }, 1200);
    }

    private void openExternal(String url) {
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Throwable t) {
            Toast.makeText(this, "没有可用浏览器", Toast.LENGTH_SHORT).show();
        }
    }

    private int dp(int v) {
        return (int) (v * getResources().getDisplayMetrics().density + 0.5f);
    }

    @Override
    protected void onDestroy() {
        try {
            if (web != null) {
                web.stopLoading();
                web.loadUrl("about:blank");
                web.destroy();
                web = null;
            }
        } catch (Throwable ignored) {
        }
        super.onDestroy();
    }
}