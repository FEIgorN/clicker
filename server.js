const express = require("express");
const http = require("http");
const socketIo = require("socket.io");
const cors = require("cors");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Store connected clients with better tracking
const mobileClients = new Map(); // socketId -> { socket, timestamp, data }
const desktopClients = new Map(); // socketId -> { socket, timestamp, data, computerName }
const powerShellClients = new Map(); // computerName -> { lastSeen, connectionCount }

// Store commands for PowerShell clients
const commands = [];
let nextCommandId = 1;

// Clean up old executed commands every 30 seconds
setInterval(() => {
  const now = Date.now();
  const thirtySecondsAgo = now - 30 * 1000; // 30 seconds

  // Remove commands older than 30 seconds
  const initialLength = commands.length;
  for (let i = commands.length - 1; i >= 0; i--) {
    const commandTime = new Date(commands[i].timestamp).getTime();
    if (commandTime < thirtySecondsAgo) {
      commands.splice(i, 1);
    }
  }

  if (commands.length < initialLength) {
    console.log(
      `Cleaned up ${
        initialLength - commands.length
      } old commands (older than 30s)`
    );

    // Notify all connected status pages about the cleanup
    io.emit("commands-cleanup", {
      totalCommands: commands.length,
      recentCommands: commands.slice(-10).reverse(),
    });
  }
}, 30 * 1000); // 30 seconds

// Clean up stale PowerShell clients every minute
setInterval(() => {
  const now = Date.now();
  const fiveMinutesAgo = now - 5 * 60 * 1000;

  let cleanedCount = 0;
  for (const [computerName, client] of powerShellClients.entries()) {
    if (client.lastSeen < fiveMinutesAgo) {
      powerShellClients.delete(computerName);
      cleanedCount++;
    }
  }

  if (cleanedCount > 0) {
    console.log(`Cleaned up ${cleanedCount} stale PowerShell clients`);
  }
}, 60 * 1000); // 1 minute

// Socket.IO connection handling
io.on("connection", (socket) => {
  console.log(`New client connected: ${socket.id}`);

  // Handle mobile app connections
  socket.on("mobile-connect", (data) => {
    // Check if this mobile client is already connected
    for (const [existingId, existingClient] of mobileClients.entries()) {
      if (
        existingClient.data &&
        existingClient.data.deviceId === data.deviceId
      ) {
        // Remove old connection
        mobileClients.delete(existingId);
        console.log(`Replaced existing mobile connection: ${existingId}`);
      }
    }

    mobileClients.set(socket.id, {
      socket: socket,
      timestamp: Date.now(),
      data: data,
    });

    socket.mobileClient = true;
    console.log(`Mobile client connected: ${socket.id}`);
    socket.emit("connection-status", {
      status: "connected",
      message: "Mobile app connected successfully",
    });

    // Broadcast to all desktop clients that a mobile app is connected
    io.emit("mobile-status", { connected: true, count: mobileClients.size });
  });

  // Handle desktop client connections
  socket.on("desktop-connect", (data) => {
    const computerName =
      data.computerName || `Computer-${socket.id.slice(0, 8)}`;

    // Check if this computer is already connected via Socket.IO
    for (const [existingId, existingClient] of desktopClients.entries()) {
      if (existingClient.computerName === computerName) {
        // Remove old connection
        desktopClients.delete(existingId);
        console.log(
          `Replaced existing desktop connection: ${existingId} for ${computerName}`
        );
      }
    }

    desktopClients.set(socket.id, {
      socket: socket,
      timestamp: Date.now(),
      data: data,
      computerName: computerName,
    });

    socket.desktopClient = true;
    socket.computerName = computerName;

    console.log(`Desktop client connected: ${computerName} (${socket.id})`);
    socket.emit("connection-status", {
      status: "connected",
      message: "Desktop client connected successfully",
    });

    // Broadcast to all mobile clients that a desktop is connected
    io.emit("desktop-status", {
      connected: true,
      count: getTotalDesktopCount(),
      computerName: computerName,
    });
  });

  // Handle commands from mobile app
  socket.on("desktop-command", (data) => {
    if (!socket.mobileClient) {
      console.log("Command received from non-mobile client, ignoring");
      return;
    }

    console.log(`Command received from mobile: ${data.command}`);

    // Store command for PowerShell clients
    const command = {
      id: nextCommandId++,
      command: data.command,
      timestamp: data.timestamp || new Date().toISOString(),
      source: "mobile",
      executed: false,
    };
    commands.push(command);

    // Broadcast command to all desktop clients
    io.emit("execute-command", {
      command: data.command,
      timestamp: data.timestamp,
      source: "mobile",
    });

    // Send real-time update to all connected status pages
    io.emit("command-update", {
      command: command,
      totalCommands: commands.length,
      recentCommands: commands.slice(-10).reverse(),
    });

    // Log the command
    console.log(
      `Command "${
        data.command
      }" sent to ${getTotalDesktopCount()} desktop clients`
    );
  });

  // Handle command execution confirmation from desktop clients
  socket.on("command-executed", (data) => {
    if (!socket.desktopClient) return;

    console.log(`Command executed on ${socket.computerName}: ${data.command}`);

    // Notify mobile clients about successful execution
    io.emit("command-status", {
      computerName: socket.computerName,
      command: data.command,
      status: "executed",
      timestamp: new Date().toISOString(),
    });
  });

  // Handle disconnection
  socket.on("disconnect", () => {
    console.log(`Client disconnected: ${socket.id}`);

    if (socket.mobileClient) {
      mobileClients.delete(socket.id);
      console.log(`Mobile client disconnected. Total: ${mobileClients.size}`);
      io.emit("mobile-status", {
        connected: mobileClients.size > 0,
        count: mobileClients.size,
      });
    }

    if (socket.desktopClient) {
      desktopClients.delete(socket.id);
      console.log(
        `Desktop client disconnected. Total: ${getTotalDesktopCount()}`
      );
      io.emit("desktop-status", {
        connected: getTotalDesktopCount() > 0,
        count: getTotalDesktopCount(),
      });
    }
  });
});

// Helper function to get total desktop count (Socket.IO + PowerShell)
function getTotalDesktopCount() {
  return desktopClients.size + powerShellClients.size;
}

// API endpoints
app.get("/api/status", (req, res) => {
  res.json({
    mobileClients: mobileClients.size,
    desktopClients: getTotalDesktopCount(),
    socketIoDesktops: desktopClients.size,
    powerShellDesktops: powerShellClients.size,
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

app.get("/api/clients", (req, res) => {
  const clients = [];

  // Add Socket.IO clients
  for (const [socketId, client] of desktopClients.entries()) {
    clients.push({
      id: socketId,
      type: "desktop-socketio",
      computerName: client.computerName,
      connectedAt: client.timestamp,
      connectionType: "Socket.IO",
    });
  }

  for (const [socketId, client] of mobileClients.entries()) {
    clients.push({
      id: socketId,
      type: "mobile",
      connectedAt: client.timestamp,
      connectionType: "Socket.IO",
    });
  }

  // Add PowerShell clients
  for (const [computerName, client] of powerShellClients.entries()) {
    clients.push({
      id: `ps-${computerName}`,
      type: "desktop-powershell",
      computerName: computerName,
      connectedAt: client.lastSeen,
      connectionType: "PowerShell",
      connectionCount: client.connectionCount,
    });
  }

  res.json(clients);
});

// Add missing endpoints for PowerShell client
app.post("/api/register", (req, res) => {
  const { computerName, type, timestamp } = req.body;
  console.log(`Client registration: ${computerName} (${type}) at ${timestamp}`);

  // Add to desktop clients if it's a desktop
  if (type === "desktop") {
    // Update PowerShell client tracking
    if (powerShellClients.has(computerName)) {
      const existing = powerShellClients.get(computerName);
      existing.connectionCount++;
      existing.lastSeen = Date.now();
      console.log(
        `PowerShell desktop client reconnected: ${computerName} (connection #${existing.connectionCount})`
      );
    } else {
      powerShellClients.set(computerName, {
        lastSeen: Date.now(),
        connectionCount: 1,
      });
      console.log(`PowerShell desktop client registered: ${computerName}`);
    }

    // Broadcast to all mobile clients that a desktop is connected
    io.emit("desktop-status", {
      connected: true,
      count: getTotalDesktopCount(),
      computerName: computerName,
    });
  }

  res.json({ message: "Client registered successfully" });
});

app.get("/api/commands", (req, res) => {
  // Return pending commands for PowerShell clients
  const pendingCommands = commands.filter((cmd) => !cmd.executed);
  res.json({ commands: pendingCommands });
});

app.post("/api/commands/:id/execute", (req, res) => {
  const { id } = req.params;
  const { computerName } = req.body;

  const command = commands.find((cmd) => cmd.id == id);
  if (command) {
    command.executed = true;
    command.executedBy = computerName;
    command.executedAt = new Date().toISOString();
    console.log(`Command ${id} marked as executed by ${computerName}`);

    // Update PowerShell client last seen time
    if (powerShellClients.has(computerName)) {
      powerShellClients.get(computerName).lastSeen = Date.now();
    }

    res.json({ message: "Command marked as executed" });
  } else {
    res.status(404).json({ error: "Command not found" });
  }
});

// Serve a simple status page with refresh button
app.get("/", (req, res) => {
  const totalDesktops = getTotalDesktopCount();

  // Get recent commands for display
  const recentCommands = commands.slice(-10).reverse(); // Last 10 commands

  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Desktop Controller Server</title>
      <meta http-equiv="refresh" content="300">
      <script src="/socket.io/socket.io.js"></script>
      <style>
        body { 
          font-family: Arial, sans-serif; 
          margin: 40px; 
          background-color: #f5f5f5;
        }
        .container {
          max-width: 1000px;
          margin: 0 auto;
          background: white;
          padding: 30px;
          border-radius: 10px;
          box-shadow: 0 2px 10px rgba(0,0,0,0.1);
        }
        .status { 
          padding: 20px; 
          margin: 15px 0; 
          border-radius: 8px; 
          border-left: 5px solid;
        }
        .online { 
          background-color: #d4edda; 
          border-left-color: #28a745;
        }
        .offline { 
          background-color: #f8d7da; 
          border-left-color: #dc3545;
        }
        .count { 
          font-size: 32px; 
          font-weight: bold; 
          margin: 10px 0;
        }
        .refresh-btn {
          background: #007bff;
          color: white;
          border: none;
          padding: 12px 24px;
          border-radius: 5px;
          cursor: pointer;
          font-size: 16px;
          margin: 20px 0;
        }
        .refresh-btn:hover {
          background: #0056b3;
        }
        .details {
          background: #f8f9fa;
          padding: 15px;
          border-radius: 5px;
          margin: 15px 0;
        }
        .client-list {
          margin-top: 20px;
        }
        .client-item {
          background: #e9ecef;
          padding: 10px;
          margin: 5px 0;
          border-radius: 5px;
          border-left: 3px solid #007bff;
        }
        .timestamp {
          color: #6c757d;
          font-size: 12px;
        }
        .attack-messages {
          background: #fff3cd;
          border: 1px solid #ffeaa7;
          border-radius: 8px;
          padding: 20px;
          margin: 20px 0;
        }
        .attack-title {
          color: #856404;
          font-size: 18px;
          font-weight: bold;
          margin-bottom: 15px;
        }
        .command-item {
          background: white;
          padding: 10px;
          margin: 8px 0;
          border-radius: 5px;
          border-left: 4px solid #ffc107;
        }
        .command-home {
          border-left-color: #28a745;
        }
        .command-away {
          border-left-color: #dc3545;
        }
        .command-home-attacking {
          border-left-color: #ffc107;
          background-color: #fff8e1;
        }
        .command-away-attacking {
          border-left-color: #6f42c1;
          background-color: #f3e5f5;
        }
        .command-time {
          color: #6c757d;
          font-size: 11px;
          float: right;
        }
        .grid-container {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 20px;
          margin: 20px 0;
        }
        .realtime-indicator {
          background: #28a745;
          color: white;
          padding: 5px 10px;
          border-radius: 15px;
          font-size: 12px;
          display: inline-block;
          margin-left: 10px;
        }
        .new-command {
          animation: highlight 2s ease-in-out;
        }
        @keyframes highlight {
          0% { transform: scale(1); }
          50% { transform: scale(1.02); background-color: #fff3cd; }
          100% { transform: scale(1); }
        }
        .info-text {
          background: #e3f2fd;
          color: #1976d2;
          padding: 10px 15px;
          border-radius: 5px;
          border-left: 4px solid #2196f3;
          margin: 15px 0;
          font-size: 14px;
        }
        .countdown-timer {
          background: #ff5722;
          color: white;
          padding: 3px 8px;
          border-radius: 12px;
          font-size: 10px;
          font-weight: bold;
          float: right;
          margin-left: 10px;
          animation: pulse 1s infinite;
        }
        @keyframes pulse {
          0% { opacity: 1; }
          50% { opacity: 0.7; }
          100% { opacity: 1; }
        }
        .command-item.fade-out {
          animation: fadeOut 0.5s ease-out forwards;
        }
        @keyframes fadeOut {
          0% { opacity: 1; transform: translateX(0); }
          100% { opacity: 0; transform: translateX(-20px); }
        }
      </style>
    </head>
    <body>
      <div class="container">
        <h1>🏠 Desktop Controller Server <span class="realtime-indicator">🔄 LIVE</span></h1>
        <p><strong>Server running on port 3000</strong></p>
        
        <button class="refresh-btn" onclick="location.reload()">🔄 Manual Refresh</button>
        <p class="timestamp">Auto-refresh every 5 minutes | Real-time updates active | Last updated: ${new Date().toLocaleString()}</p>
        <p class="info-text">💡 Commands are automatically deleted after 30 seconds</p>
        
        <div class="grid-container">
          <div class="status ${mobileClients.size > 0 ? "online" : "offline"}">
            <h3>📱 Mobile Clients</h3>
            <div class="count">${mobileClients.size}</div>
            <p>Status: ${mobileClients.size > 0 ? "Online" : "Offline"}</p>
          </div>
          
          <div class="status ${totalDesktops > 0 ? "online" : "offline"}">
            <h3>💻 Desktop Clients</h3>
            <div class="count">${totalDesktops}</div>
            <p>Status: ${totalDesktops > 0 ? "Online" : "Offline"}</p>
            <div class="details">
              <strong>Breakdown:</strong><br>
              • Socket.IO Desktops: ${desktopClients.size}<br>
              • PowerShell Desktops: ${powerShellClients.size}
            </div>
          </div>
        </div>
        
        <div class="attack-messages">
          <div class="attack-title">⚔️ Recent Commands & Attack Messages</div>
          <div id="commands-container">
            ${
              recentCommands.length > 0
                ? recentCommands
                    .map((cmd) => {
                      const cmdClass =
                        cmd.command === "home"
                          ? "command-home"
                          : cmd.command === "away"
                          ? "command-away"
                          : cmd.command === "home-attacking"
                          ? "command-home-attacking"
                          : cmd.command === "away-attacking"
                          ? "command-away-attacking"
                          : "";
                      const cmdIcon =
                        cmd.command === "home"
                          ? "🏠"
                          : cmd.command === "away"
                          ? "🚪"
                          : cmd.command === "home-attacking"
                          ? "⚔️"
                          : cmd.command === "away-attacking"
                          ? "⚔️"
                          : "📱";
                      const cmdDisplay =
                        cmd.command === "home"
                          ? "HOME"
                          : cmd.command === "away"
                          ? "AWAY"
                          : cmd.command === "home-attacking"
                          ? "HOME TEAM ATTACKING!"
                          : cmd.command === "away-attacking"
                          ? "AWAY TEAM ATTACKING!"
                          : cmd.command;
                      return `<div class="command-item ${cmdClass}" data-command-id="${
                        cmd.id
                      }" data-timestamp="${cmd.timestamp}">
                        <span class="countdown-timer" id="countdown-${
                          cmd.id
                        }">30s</span>
                        <span class="command-time">${new Date(
                          cmd.timestamp
                        ).toLocaleString()}</span>
                        <strong>${cmdIcon} ${cmdDisplay.toUpperCase()}</strong><br>
                        <small>Executed: ${cmd.executed ? "Yes" : "No"}</small>
                        ${
                          cmd.executedBy
                            ? `<br><small>By: ${cmd.executedBy}</small>`
                            : ""
                        }
                      </div>`;
                    })
                    .join("")
                : "<p>No commands received yet.</p>"
            }
          </div>
        </div>
        
        <div class="client-list">
          <h3>🔍 Connected Clients Details</h3>
          ${Array.from(desktopClients.values())
            .map(
              (client) =>
                `<div class="client-item">
                <strong>🖥️ ${client.computerName}</strong> (Socket.IO)<br>
                <span class="timestamp">Connected: ${new Date(
                  client.timestamp
                ).toLocaleString()}</span>
              </div>`
            )
            .join("")}
          ${Array.from(powerShellClients.entries())
            .map(
              ([name, client]) =>
                `<div class="client-item">
                <strong>🖥️ ${name}</strong> (PowerShell)<br>
                <span class="timestamp">Last seen: ${new Date(
                  client.lastSeen
                ).toLocaleString()} | Connections: ${
                  client.connectionCount
                }</span>
              </div>`
            )
            .join("")}
          ${Array.from(mobileClients.values())
            .map(
              (client) =>
                `<div class="client-item">
                <strong>📱 Mobile App</strong> (Socket.IO)<br>
                <span class="timestamp">Connected: ${new Date(
                  client.timestamp
                ).toLocaleString()}</span>
              </div>`
            )
            .join("")}
        </div>
        
        <p><strong>Mobile app should connect to: <code>http://YOUR_SERVER_IP:3000</code></strong></p>
      </div>

      <script>
        // Connect to WebSocket for real-time updates
        const socket = io();
        
        // Handle real-time command updates
        socket.on('command-update', function(data) {
          console.log('New command received:', data.command);
          
          // Update the timestamp
          document.querySelector('.timestamp').textContent = 
            'Auto-refresh every 5 minutes | Real-time updates active | Last updated: ' + new Date().toLocaleString();
          
          // Add new command to the top of the list
          const commandsContainer = document.getElementById('commands-container');
          const newCommand = createCommandElement(data.command);
          
          // Add highlight animation class
          newCommand.classList.add('new-command');
          
          // Insert at the top
          if (commandsContainer.firstChild) {
            commandsContainer.insertBefore(newCommand, commandsContainer.firstChild);
          } else {
            commandsContainer.appendChild(newCommand);
          }
          
          // Remove highlight class after animation
          setTimeout(() => {
            newCommand.classList.remove('new-command');
          }, 2000);
          
          // Start countdown timer for this command
          startCountdownTimer(data.command.id, data.command.timestamp);
          
          // Keep only last 10 commands
          const allCommands = commandsContainer.querySelectorAll('.command-item');
          if (allCommands.length > 10) {
            for (let i = 10; i < allCommands.length; i++) {
              allCommands[i].remove();
            }
          }
        });
        
        // Handle commands cleanup from server
        socket.on('commands-cleanup', function(data) {
          console.log('Commands cleaned up by server');
          
          // Update the commands container with the new list
          const commandsContainer = document.getElementById('commands-container');
          commandsContainer.innerHTML = '';
          
          if (data.recentCommands.length > 0) {
            data.recentCommands.forEach(cmd => {
              const cmdElement = createCommandElement(cmd);
              commandsContainer.appendChild(cmdElement);
              startCountdownTimer(cmd.id, cmd.timestamp);
            });
          } else {
            commandsContainer.innerHTML = '<p>No commands received yet.</p>';
          }
        });
        
        // Function to start countdown timer for a command
        function startCountdownTimer(commandId, timestamp) {
          const countdownElement = document.getElementById('countdown-' + commandId);
          if (!countdownElement) return;
          
          const commandTime = new Date(timestamp).getTime();
          const now = Date.now();
          let timeLeft = 30 - Math.floor((now - commandTime) / 1000);
          
          if (timeLeft <= 0) {
            // Command should be deleted
            const commandElement = document.querySelector('[data-command-id="' + commandId + '"]');
            if (commandElement) {
              commandElement.classList.add('fade-out');
              setTimeout(() => {
                if (commandElement.parentNode) {
                  commandElement.remove();
                }
              }, 500);
            }
            return;
          }
          
          // Update countdown display
          countdownElement.textContent = timeLeft + 's';
          
          // Continue countdown
          const countdownInterval = setInterval(() => {
            timeLeft--;
            
            if (timeLeft <= 0) {
              clearInterval(countdownInterval);
              countdownElement.textContent = '0s';
              
              // Fade out and remove command
              const commandElement = document.querySelector('[data-command-id="' + commandId + '"]');
              if (commandElement) {
                commandElement.classList.add('fade-out');
                setTimeout(() => {
                  if (commandElement.parentNode) {
                    commandElement.remove();
                  }
                }, 500);
              }
            } else {
              countdownElement.textContent = timeLeft + 's';
              
              // Change color when getting close to deletion
              if (timeLeft <= 5) {
                countdownElement.style.background = '#f44336'; // Red
                countdownElement.style.animation = 'pulse 0.5s infinite';
              } else if (timeLeft <= 10) {
                countdownElement.style.background = '#ff9800'; // Orange
                countdownElement.style.animation = 'pulse 1s infinite';
              }
            }
          }, 1000);
        }
        
        // Start countdown timers for existing commands on page load
        document.addEventListener('DOMContentLoaded', function() {
          const existingCommands = document.querySelectorAll('.command-item');
          existingCommands.forEach(cmd => {
            const commandId = cmd.getAttribute('data-command-id');
            const timestamp = cmd.getAttribute('data-timestamp');
            if (commandId && timestamp) {
              startCountdownTimer(commandId, timestamp);
            }
          });
        });
        
        // Function to create command element
        function createCommandElement(cmd) {
          const cmdClass = 
            cmd.command === 'home' ? 'command-home' : 
            cmd.command === 'away' ? 'command-away' :
            cmd.command === 'home-attacking' ? 'command-home-attacking' :
            cmd.command === 'away-attacking' ? 'command-away-attacking' : '';
          
          const cmdIcon = 
            cmd.command === 'home' ? '🏠' :
            cmd.command === 'away' ? '🚪' :
            cmd.command === 'home-attacking' ? '⚔️' :
            cmd.command === 'away-attacking' ? '⚔️' : '📱';
          
          const cmdDisplay = 
            cmd.command === 'home' ? 'HOME' :
            cmd.command === 'away' ? 'AWAY' :
            cmd.command === 'home-attacking' ? 'HOME TEAM ATTACKING!' :
            cmd.command === 'away-attacking' ? 'AWAY TEAM ATTACKING!' : cmd.command;
          
          const div = document.createElement('div');
          div.className = 'command-item ' + cmdClass;
          div.setAttribute('data-command-id', cmd.id);
          div.innerHTML = \`
            <span class="countdown-timer" id="countdown-\${cmd.id}">30s</span>
            <span class="command-time">\${new Date(cmd.timestamp).toLocaleString()}</span>
            <strong>\${cmdIcon} \${cmdDisplay.toUpperCase()}</strong><br>
            <small>Executed: \${cmd.executed ? 'Yes' : 'No'}</small>
            \${cmd.executedBy ? \`<br><small>By: \${cmd.executedBy}</small>\` : ''}
          \`;
          
          return div;
        }
        
        // Handle connection status
        socket.on('connect', function() {
          console.log('Connected to server for real-time updates');
        });
        
        socket.on('disconnect', function() {
          console.log('Disconnected from server');
        });
      </script>
    </body>
    </html>
  `);
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Desktop Controller Server running on port ${PORT}`);
  console.log(`📱 Mobile app should connect to: http://YOUR_SERVER_IP:${PORT}`);
  console.log(
    `💻 Desktop clients should connect to: http://YOUR_SERVER_IP:${PORT}`
  );

  // Get local IP address
  const { networkInterfaces } = require("os");
  const nets = networkInterfaces();
  const results = {};

  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === "IPv4" && !net.internal) {
        if (!results[name]) {
          results[name] = [];
        }
        results[name].push(net.address);
      }
    }
  }

  console.log("\n🌐 Available network interfaces:");
  Object.keys(results).forEach((name) => {
    results[name].forEach((ip) => {
      console.log(`   ${name}: http://${ip}:${PORT}`);
    });
  });
});
