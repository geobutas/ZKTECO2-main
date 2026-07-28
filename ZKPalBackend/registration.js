const express = require('express');
const crypto = require('crypto');
const app = express();
const PORT = 8091;

// ========================================== 
//  CONFIGURATION
// ==========================================
const NEW_USER = {
  pin: "899",
  cardNo: "",
  password: "",
  name: "JohnDoe",
  group: "0",
  startTime: "0",
  endTime: "0",
  superAuthorize: "0",
  disable: "0",
  timezoneId: "1",
  doorId: "3"
};

let commandQueue = [];
let registrationStarted = false;

app.use(express.text({ type: '*/*' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  console.log(`\n📥 [${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
  next();
});

console.log(`\n⏳ Server running on port ${PORT}`);
console.log(`👤 Injecting user: Pin=${NEW_USER.pin} (${NEW_USER.name})`);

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
// 1. HANDSHAKE
// ==========================================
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

// ==========================================
// 2. DEVICE REGISTRY
// ==========================================
app.post('/iclock/registry', (req, res) => {
  console.log("📌 Registry payload:");
  console.log((req.body || "").trim());
  return sendZK(res, "RegistryCode=1234567890\r\n");
});

// ==========================================
// 3. PUSH SESSION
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
// 4. COMMAND DELIVERY (queue)
// ==========================================
app.get('/iclock/getrequest', (req, res) => {
  const sn = req.query.SN;

  if (!registrationStarted) {
    console.log(`📦 Building command queue for device ${sn}`);

    // Command 1: USER table – header + data on separate lines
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
    ].join('\t');

    const userCmd = "C:201:DATA UPDATE user\r\n" + userFields + "\r\n";

    // Command 2: USERAUTHORIZE table
    const authFields = [
      `Pin=${NEW_USER.pin}`,
      `AuthorizeTimezoneId=${NEW_USER.timezoneId}`,
      `AuthorizeDoorId=${NEW_USER.doorId}`
    ].join('\t');

    const authCmd = "C:202:DATA UPDATE userauthorize\r\n" + authFields + "\r\n";

    commandQueue.push(userCmd, authCmd);
    registrationStarted = true;
  }

  if (commandQueue.length > 0) {
    const cmd = commandQueue.shift();
    console.log(`🎯 Sending command:\n${cmd.replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}`);
    return sendZK(res, cmd);
  }

  return sendZK(res, "OK");
});

// ==========================================
// 5. DEVICE FEEDBACK
// ==========================================
app.post('/iclock/devicecmd', (req, res) => {
  const payload = (req.body || "").trim();
  console.log("\n💬 Device Feedback:");
  console.log(payload);

  if (payload.includes('Return=0')) {
    console.log(`✅ Command successful.`);
    if (commandQueue.length === 0) {
      console.log(`🎉 All commands processed! User ${NEW_USER.pin} fully registered.`);
    }
  } else {
    console.log(`❌ Command failed: ${payload}`);
    console.log("💥 Registration failed. Restart the script to try again.");
    process.exit(1);
  }

  return sendZK(res, "OK");
});

// ==========================================
// 6. REAL‑TIME DATA
// ==========================================
app.post('/iclock/cdata', (req, res) => {
  console.log(`\n🔔 Real‑time data from SN: ${req.query.SN}, Table: ${req.query.table}`);
  console.log(req.body);
  return sendZK(res, "OK");
});

// Fallback
app.use((req, res) => sendZK(res, "OK"));

app.listen(PORT, () => {
  console.log(`🚀 ZKTeco ADMS Push Server ready on port ${PORT}`);
});