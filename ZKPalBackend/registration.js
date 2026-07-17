const express = require('express');
const crypto = require('crypto');
const app = express();
const PORT = 8091;

// ==========================================
// 📝 CONFIGURATION – Adjust these for your user
// ==========================================
const NEW_USER = {
  pin: "99",                      // Personnel ID (must match)
  cardNo: "9224516",              // Card number
  password: "",                   // Password (empty if none)
  name: "John Doe",               // Full name (spaces allowed)
  group: "1",                     // Group number
  startTime: "0",
  endTime: "0",
  superAuthorize: "0",
  disable: "0",
  // Authorization settings (for userauthorize table)
  timezoneId: "1",
  doorId: "3"
};

// Command queue – will hold two commands: one for user, one for userauthorize
let commandQueue = [];
let registrationStarted = false;    // Ensures we build the queue only once

app.use(express.text({ type: '*/*' }));
app.use(express.urlencoded({ extended: true }));

// Logger
app.use((req, res, next) => {
  console.log(`\n📥 [${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
  next();
});

console.log(`\n⏳ Server running on port ${PORT}`);
console.log(`👤 Injecting user: Pin=${NEW_USER.pin} (${NEW_USER.name})`);

// Helper – sends a plain text response
function sendZK(res, body) {
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': buf.length,
    'Connection': 'close'
  });
  res.end(buf);
}

// ==========================================
// 1. HANDSHAKE (Correctly echoes device version)
// ==========================================
app.get('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const options = req.query.options;
  const devicePushVer = req.query.pushver || '3.1.1';

  if (options === 'all') {
    console.log(`🔌 Handshake from SN: ${sn} (pushver: ${devicePushVer})`);

    const responseConfig = [
      "registry=ok",
      "RegistryCode=1234567890",          // Must match what you use in /iclock/registry
      `ServerVersion=${devicePushVer}`,   // Echoes the device's version
      "ServerName=NodeADMS",
      `PushVersion=${devicePushVer}`,     // Correct parameter name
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

  // Other options – just reply OK
  return sendZK(res, "OK");
});

// ==========================================
// 2. DEVICE REGISTRY
// ==========================================
app.post('/iclock/registry', (req, res) => {
  console.log("📌 Registry payload:");
  console.log((req.body || "").trim());
  // Return the same RegistryCode as in handshake
  return sendZK(res, "RegistryCode=1234567890\r\n");
});

// ==========================================
// 3. PUSH SESSION (Sets up push parameters)
// ==========================================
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

// ==========================================
// 4. COMMAND DELIVERY – Serves commands from queue
// ==========================================
app.get('/iclock/getrequest', (req, res) => {
  const sn = req.query.SN;

  // Build the queue only once, on the first call
  if (!registrationStarted) {
    console.log(`📦 Building command queue for device ${sn}`);

    // ---- Command 1: USER table ----
    const userFields = [
      `CardNo=${NEW_USER.cardNo}`,
      `Pin=${NEW_USER.pin}`,
      `Password=${NEW_USER.password}`,
      `Group=${NEW_USER.group}`,
      `StartTime=${NEW_USER.startTime}`,
      `EndTime=${NEW_USER.endTime}`,
      `Name=${NEW_USER.name}`,
      `SuperAuthorize=${NEW_USER.superAuthorize}`,
      `Disable=${NEW_USER.disable}`
    ].join('\t');   // TAB-separated

    const userCmd = "C:201:DATA UPDATE tablename=user\r\n" + userFields + "\r\n";

    // ---- Command 2: USERAUTHORIZE table ----
    const authFields = [
      `Pin=${NEW_USER.pin}`,
      `AuthorizeTimezoneId=${NEW_USER.timezoneId}`,
      `AuthorizeDoorId=${NEW_USER.doorId}`
    ].join('\t');

    const authCmd = "C:202:DATA UPDATE tablename=userauthorize\r\n" + authFields + "\r\n";

    commandQueue.push(userCmd, authCmd);
    registrationStarted = true;
  }

  // Serve the next command if available
  if (commandQueue.length > 0) {
    const cmd = commandQueue.shift();
    console.log(`🎯 Sending command:\n${cmd.replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}`);
    return sendZK(res, cmd);
  }

  // No commands left – tell device to wait
  return sendZK(res, "OK");
});

// ==========================================
// 5. DEVICE FEEDBACK – Handles success/failure for both commands
// ==========================================
app.post('/iclock/devicecmd', (req, res) => {
  const payload = (req.body || "").trim();
  console.log("\n💬 Device Feedback:");
  console.log(payload);
  console.log("------------------------------------");

  if (payload.includes('Return=0')) {
    console.log(`✅ Command successful.`);
    if (commandQueue.length === 0) {
      console.log(`🎉 All commands processed! User ${NEW_USER.pin} fully registered.`);
      // You can choose to keep the server running or exit.
      // process.exit(0);   // Uncomment if you want to stop after success
    }
  } else {
    console.log(`❌ Command failed: ${payload}`);
    // If a command fails, you may need to re-queue it.
    // For simplicity, we log and stop – you can implement re‑queue logic if needed.
    console.log("💥 Registration failed. Restart the script to try again.");
    process.exit(1);
  }

  return sendZK(res, "OK");
});

// ==========================================
// 6. REAL‑TIME DATA (optional – just logs incoming events)
// ==========================================
app.post('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const table = req.query.table;
  console.log(`\n🔔 Real‑time data from SN: ${sn}, Table: ${table}`);
  console.log(req.body);
  return sendZK(res, "OK");
});

// Fallback for any other requests
app.use((req, res) => sendZK(res, "OK"));

// ==========================================
app.listen(PORT, () => {
  console.log(`🚀 ZKTeco ADMS Push Server ready on port ${PORT}`);
});