//npm install //for installation
//node fetc.js// or just run script for usage


const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const app = express();
const PORT = 8091; 

const CSV_FILE_PATH = path.join(__dirname, 'attendance_logs.csv');

if (!fs.existsSync(CSV_FILE_PATH)) {
  fs.writeFileSync(CSV_FILE_PATH, "Timestamp,Device_SN,Raw_Log_Data\n", 'utf8');
}

let logFetchTriggered = false;
const sessionToken = crypto.randomBytes(16).toString('hex').toUpperCase();

// Parse plain text bodies (ZKTeco payload format)
app.use(express.text({ type: '*/*', limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// DIAGNOSTIC LOGGER: Shows incoming traffic structure
app.use((req, res, next) => {
  console.log(`\n📥 [${new Date().toLocaleTimeString()}] ${req.method} ${req.url}`);
  if (Object.keys(req.query).length) console.log(`   Query Params:`, req.query);
  if (req.body && typeof req.body === 'string' && req.body.trim) {
    const preview = req.body.trim().substring(0, 200);
    console.log(`   Body Preview: ${preview}${req.body.length > 200 ? '...' : ''}`);
  }
  next();
});

// 1. Handshake
app.get('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const options = req.query.options;
  const devicePushVer = req.query.pushver || '3.1.1';

  if (options === 'all') {
    console.log(`🔌 Panel [SN: ${sn}] initializing. Sending handshake parameters...`);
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

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
    return res.end(responseConfig);
  }

  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

// 2. Session Auth
app.get('/iclock/push', (req, res) => {
  const pushConfig = [
    "ServerName=NodeADMS",
    "TransTables=User Transaction",
    "Realtime=1",
    `SessionID=${sessionToken}`,
    "TimeoutSec=10"
  ].join("\r\n") + "\r\n";

  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Connection': 'close' });
  res.end(pushConfig);
});

// 3. Command Delivery 
app.get('/iclock/getrequest', (req, res) => {
  const sn = req.query.SN;

  if (!logFetchTriggered) {
    console.log(`\n🎯 Sending ATTLOG (transaction) fetch command to device...`);
    
    // ZKTeco expects 'transaction' table queries. 
    // Format: C:<id>:DATA QUERY tablename=transaction,fielddesc=*,filter=*
    const commandPayload = [
      "C:101:DATA QUERY tablename=transaction,fielddesc=*,filter=*"
    ].join("\n") + "\n";

    logFetchTriggered = true;

    res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
    return res.end(commandPayload);
  }

  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

// 4. Command Feedback Endpoint 
app.post('/iclock/devicecmd', (req, res) => {
  console.log(`💬 Device command execution feedback received: ${req.body.trim()}`);
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

// 5. Query Data Endpoint (Crucial: This is where ZKTeco answers the DATA QUERY request)
app.post('/iclock/querydata', (req, res) => {
  const sn = req.query.SN;
  const tablename = req.query.tablename;
  const rawPayload = req.body;

  console.log(`📦 Received query data payload for table: [${tablename}] from SN: [${sn}]`);

  if (rawPayload && rawPayload.trim().length > 0) {
    const lines = rawPayload.split(/\r?\n/);
    let csvLines = "";

    lines.forEach(line => {
      const trimmedLine = line.trim();
      // Skip headers (like "transaction") or empty lines
      if (trimmedLine && trimmedLine !== 'transaction' && !trimmedLine.startsWith('OK')) {
        const timestamp = new Date().toISOString();
        const cleanPayload = trimmedLine.replace(/"/g, '""');
        csvLines += `"${timestamp}","${sn}","${cleanPayload}"\n`;
      }
    });

    if (csvLines) {
      fs.appendFileSync(CSV_FILE_PATH, csvLines, 'utf8');
      console.log(`💾 SUCCESS: Saved ${lines.filter(l => l.trim() && l !== 'transaction').length} queried historical records to ${CSV_FILE_PATH}`);
      
      // Acknowledge receipt back to the device. ZKTeco expects confirmation in "table=count" style.
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
      res.end('OK');

      console.log(`🏁 Sync finalized clean. Exiting script process...`);
      setTimeout(() => process.exit(0), 1000); // Small delay to let socket flush
      return;
    }
  }

  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

// 6. Standard Real-time Data Capture
app.post('/iclock/cdata', (req, res) => {
  const sn = req.query.SN;
  const rawPayload = req.body;

  if (rawPayload && rawPayload.trim().length > 0) {
    const lines = rawPayload.split(/\r?\n/);
    let csvLines = "";

    lines.forEach(line => {
      const trimmedLine = line.trim();
      if (trimmedLine && !trimmedLine.startsWith('OK')) {
        const timestamp = new Date().toISOString();
        const cleanPayload = trimmedLine.replace(/"/g, '""');
        csvLines += `"${timestamp}","${sn}","${cleanPayload}"\n`;
      }
    });

    if (csvLines) {
      fs.appendFileSync(CSV_FILE_PATH, csvLines, 'utf8');
      console.log(`\n💾 SUCCESS: Saved ${lines.filter(l => l.trim()).length} live log records to ${CSV_FILE_PATH}`);
      
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
      res.end('OK');

      console.log(`🏁 Live sync finalized. Exiting script process...`);
      setTimeout(() => process.exit(0), 1000);
      return;
    }
  }

  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

// Catch-all Middleware
app.use((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Connection': 'close' });
  res.end('OK');
});

app.listen(PORT, () => {
  console.log(`\n🩺 Diagnostic Mode Running on Port ${PORT}...`);
});