const express = require('express');
const crypto = require('crypto');
const app = express();
const PORT = 8091;

// ==========================================
// 📝 CONFIGURATION
// ==========================================
const NEW_USER = {
  id: "99",
  name: "JohnDoe",
  cardNo: "9224516",
  pin: "1234",
  privilege: "0"
};

let registrationPushed = false;
const sessionToken = crypto.randomBytes(16).toString('hex').toUpperCase();

app.use(express.text({ type: '*/*' }));
app.use(express.urlencoded({ extended: true }));

// Logger
app.use((req, res, next) => {
  console.log(`\n📥 [${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
  next();
});

console.log(`\n⏳ Server running on port ${PORT}`);
console.log(`👤 Injecting user: ${NEW_USER.id} (${NEW_USER.name})`);

// Helper
function sendZK(res, body) {
  res.writeHead(200, {
    'Content-Type': 'text/plain',
    'Connection': 'close'
  });
  res.end(body);
}

// ==========================================
// 1. HANDSHAKE (WORKING)
// ==========================================
app.get('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const options = req.query.options;
  const devicePushVer = req.query.pushver || '3.1.1';

  if (options === 'all') {
    console.log(`🔌 Handshake from SN: ${sn}`);

    const responseConfig = [
      "registry=ok",
      "RegistryCode=OK",
      `ServerVersion=${devicePushVer}`,
      "ServerName=NodeADMS",
      "PushProtVer=1.1.1",
      "GetRequestDelay=3",
      "ErrorDelay=3",
      "TransTimes=00:00;23:59",
      "TransInterval=1",
      "TransFlag=1111111111",
      "Realtime=1",
      "Encrypt=0"
    ].join("\r\n") + "\r\n";

    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Connection': 'close'
    });

    return res.end(responseConfig);
  }

  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

// ==========================================
// 2. REGISTRY
// ==========================================
app.post('/iclock/registry', (req, res) => {
  console.log("📌 Registry payload:");
  console.log("------------------------------------");
  console.log((req.body || "").trim());
  console.log("------------------------------------");

  return sendZK(res, "OK");
});

// ==========================================
// 3. PUSH SESSION
// ==========================================
app.get('/iclock/push', (req, res) => {
  const pushConfig =
    "ServerName=NodeADMS\r\n" +
    "TransTables=User Transaction\r\n" +
    "Realtime=1\r\n" +
    `SessionID=${sessionToken}\r\n` +
    "TimeoutSec=10\r\n";

  return sendZK(res, pushConfig);
});

// ==========================================
// 4. COMMAND DELIVERY (FIXED)
// ==========================================
app.get('/iclock/getrequest', (req, res) => {
  const sn = req.query.SN;

  if (!registrationPushed) {
    console.log(`🎯 Sending user to device ${sn}`);

    const cmd =
      "C:201:DATA UPDATE tablename=user\r\n" +
      `pin=${NEW_USER.id},` +
      `name=${NEW_USER.name.replace(/\s/g, '')},` +
      `firstname=${NEW_USER.name.replace(/\s/g, '')},` +
      `lastname=,` +
      `cardno=${NEW_USER.cardNo},` +
      `deptid=1,` +
      `group=1,` +
      `privilege=${NEW_USER.privilege}\n`;

    registrationPushed = true;

    return sendZK(res, cmd); // 🔥 FIXED: actually send command
  }

  return sendZK(res, "OK");
});

// ==========================================
// 5. DEVICE RESPONSE
// ==========================================
app.post('/iclock/devicecmd', (req, res) => {
  const payload = req.body || "";

  console.log("\n💬 Device Feedback:");
  console.log("------------------------------------");
  console.log(payload.trim());
  console.log("------------------------------------");

  if (payload.includes('ID=201&Return=0')) {
    console.log(`✅ SUCCESS: User ${NEW_USER.id} added!`);
    process.exit(0);
  } else {
    console.log(`❌ Failed. Retrying...`);
    registrationPushed = false;
  }

  return sendZK(res, "OK");
});

// ==========================================
// FALLBACKS
// ==========================================
app.post('/iclock/cdata', (req, res) => sendZK(res, "OK"));
app.use((req, res) => sendZK(res, "OK"));

// ==========================================
app.listen(PORT);