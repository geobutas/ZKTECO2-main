
// beep.js – sends a single Beep command to the InBio panel
const express = require('express');
const crypto = require('crypto');
const app = express();
const PORT = 8091;

// ------------------------------------------------------------
// Keep track of whether we already sent the beep command
let beepSent = false;

app.use(express.text({ type: '*/*' }));
app.use(express.urlencoded({ extended: true }));

// Logger
app.use((req, res, next) => {
  console.log(`\n📥 [${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
  next();
});

console.log(`⏳ Beep server on port ${PORT} – waiting for device…`);

function sendZK(res, body) {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': buf.length,
    'Connection': 'close'
  });
  res.end(buf);
}

// ------------------------------------------------------------
// 1. HANDSHAKE
app.get('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const options = req.query.options;
  const devicePushVer = req.query.pushver || '3.1.1';

  if (options === 'all') {
    console.log(`🔌 Handshake from SN: ${sn} (pushver: ${devicePushVer})`);

    const responseConfig = [
      "registry=ok",
      "RegistryCode=1234567890",
      `ServerVersion=${devicePushVer}`,
      "ServerName=NodeADMS",
      `PushVersion=${devicePushVer}`,
      "GetRequestDelay=3",
      "ErrorDelay=3",
      "TransTimes=00:00;23:59",
      "TransInterval=1",
      "TransFlag=1111111111",
      "Realtime=1",
      "Encrypt=0"
    ].join("\r\n") + "\r\n";

    return sendZK(res, responseConfig);
  }

  return sendZK(res, "OK");
});

// ------------------------------------------------------------
// 2. DEVICE REGISTRY
app.post('/iclock/registry', (req, res) => {
  console.log("📌 Registry payload:");
  console.log((req.body || "").trim());
  return sendZK(res, "RegistryCode=1234567890\r\n");
});

// ------------------------------------------------------------
// 3. PUSH SESSION
app.get('/iclock/push', (req, res) => {
  const sn = req.query.SN;
  const devicePushVer = req.query.pushver || '3.1.1';
  const sessionToken = crypto.randomBytes(16).toString('hex').toUpperCase();

  console.log(`⚙️ Push session for SN: ${sn}, version: ${devicePushVer}`);
  console.log(`🎫 SessionID: ${sessionToken}`);

  const pushConfig = [
    `ServerVersion=${devicePushVer}`,
    "ServerName=NodeADMS",
    `PushVersion=${devicePushVer}`,
    "ErrorDelay=30",
    "RequestDelay=10",
    "TransTimes=00:00;23:59",
    "TransInterval=5",
    "TransTables=User Transaction",
    "Realtime=1",
    `SessionID=${sessionToken}`,
    "TimeoutSec=10"
  ].join("\r\n") + "\r\n";

  return sendZK(res, pushConfig);
});

// ------------------------------------------------------------
// 4. COMMAND DELIVERY – send exactly “C:2:Beep”
app.get('/iclock/getrequest', (req, res) => {
  if (!beepSent) {
    console.log("🎯 Sending Beep command to device");
    beepSent = true;

    const cmd = "C:2:Beep\r\n";        // exactly as you requested
    return sendZK(res, cmd);
  }

  // No more commands – tell device to wait
  return sendZK(res, "OK");
});

// ------------------------------------------------------------
// 5. DEVICE FEEDBACK
app.post('/iclock/devicecmd', (req, res) => {
  const payload = (req.body || "").trim();
  console.log("\n💬 Device Feedback:");
  console.log(payload);

  if (payload.includes('Return=0')) {
    console.log("✅ Beep command succeeded – you should hear a beep!");
  } else {
    console.log(`❌ Beep command failed: ${payload}`);
  }

  return sendZK(res, "OK");
});

// ------------------------------------------------------------
// 6. REAL‑TIME DATA (just log it)
app.post('/iclock/cdata', (req, res) => {
  console.log(`\n🔔 Real‑time data: ${req.query.table}\n${req.body}`);
  return sendZK(res, "OK");
});

// Fallback
app.use((req, res) => sendZK(res, "OK"));

app.listen(PORT, () => {
  console.log(`🚀 Beep server ready on port ${PORT}`);
});