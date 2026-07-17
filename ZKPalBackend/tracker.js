//npm install //for installation
//node tracker.js// or just run script for usage

const express = require('express');
const crypto = require('crypto'); // Built-in Node library to generate clean Session IDs
const app = express();
const PORT = 8091; 

// Middleware to parse text and URL-encoded payloads
app.use(express.text({ type: '*/*' }));
app.use(express.urlencoded({ extended: true }));

// CATCH-ALL ROUTE LOGGER
app.use((req, res, next) => {
  console.log(`\n📥 [${new Date().toLocaleTimeString()}] RECEIVED: ${req.method} ${req.url}`);
  next();
});

// 1. Handshake Initialization
app.get('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const options = req.query.options;
  const devicePushVer = req.query.pushver || '3.1.1';

  if (options === 'all') {
    console.log(`🔌 Initializing handshake with InBio Panel (SN: ${sn}) running pushver: ${devicePushVer}...`);
    
    const responseConfig = [
      "registry=ok",
      "RegistryCode=OK",
      `ServerVersion=${devicePushVer}`,
      "ServerName=NodeADMS",
      "PushProtVer=1.1.1",
      "GetRequestDelay=10",
      "ErrorDelay=10",
      "TransTimes=00:00;23:59",
      "TransInterval=5",
      "TransFlag=1111111111",
      "Realtime=1",
      "Encrypt=0"
    ].join("\r\n") + "\r\n";

    res.removeHeader('X-Powered-By');
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(responseConfig),
      'Connection': 'close' // Forces low-level socket close so the device parses immediately
    });
    return res.end(responseConfig);
  }

  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
  res.end('OK');
});

// 2. Device Registration
app.post('/iclock/registry', (req, res) => {
  const sn = req.query.SN;
  console.log(`🔑 Device registration attempt from Panel (SN: ${sn})...`);

  const responseData = "RegistryCode=1234567890\r\n";

  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(responseData),
    'Connection': 'close'
  });
  
  console.log(`✅ Approved Panel (SN: ${sn}) with RegistryCode: 1234567890`);
  res.end(responseData);
});

// 3. Push Configuration Download (Now using secure uppercase UUID / Session Token)
app.get('/iclock/push', (req, res) => {
  const sn = req.query.SN;
  const devicePushVer = req.query.pushver || '3.1.1';
  
  // Generates a proper, uppercase 32-character hexadecimal SessionID as expected by ADMS
  const sessionToken = crypto.randomBytes(16).toString('hex').toUpperCase();

  console.log(`⚙️ Sending PUSH parameters to Panel (SN: ${sn}) matching version: ${devicePushVer}...`);
  console.log(`🎫 Assigned Session ID: ${sessionToken}`);

  const pushConfig = [
    `ServerVersion=${devicePushVer}`,
    "ServerName=NodeADMS",
    `PushVersion=${devicePushVer}`,
    "ErrorDelay=30",
    "RequestDelay=10",
    "TransTimes=00:00;23:59", // Explicit transmission window
    "TransInterval=5",
    "TransTables=User Transaction",
    "Realtime=1",
    `SessionID=${sessionToken}`, // Clean hex string format
    "TimeoutSec=10"
  ].join("\r\n") + "\r\n";

  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(pushConfig),
    'Connection': 'close' // Critical for device buffer flushes
  });
  
  res.end(pushConfig);
});

// 4. Command Pulling Endpoint
app.get('/iclock/getrequest', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
  res.end('OK');
});

// 5. Real-Time Data Receiver
app.post('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const table = req.query.table; 
  const rawPayload = req.body;

  console.log(`\n🔔 NEW LOG RECEIVED FROM INBIO (SN: ${sn}, Table: ${table})`);
  console.log('--- Raw Data ---');
  console.log(rawPayload);
  console.log('----------------');

  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
  res.end('OK');
});

app.listen(PORT, () => {
  console.log(`🚀 ADMS Push Server fully operational on port ${PORT}`);
});