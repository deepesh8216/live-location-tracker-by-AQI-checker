
const fs = require("fs")
const path = require("path")

// Load secrets from .env
const envPath = path.join(__dirname, ".env")

if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
        const trimmed = line.trim()

        if (!trimmed || trimmed.startsWith("#")) continue

        const eq = trimmed.indexOf("=")
        if (eq === -1) continue

        const key = trimmed.slice(0, eq).trim()
        const value = trimmed.slice(eq + 1).trim()

        if (!process.env[key]) {
            process.env[key] = value
        }
    }
}

const { tunnel: cloudflaredTunnel } = require("cloudflared")
const cookieParser = require("cookie-parser")
const socketIO = require("socket.io")
const config = require("./config")
const express = require("express")
const tarkine = require("tarkine")
const http = require("http")

// Check required credentials
if (!config.username || !config.password || !config.token) {
    console.error(
        "Missing ADMIN_USERNAME, ADMIN_PASSWORD, or AUTH_TOKEN in .env"
    )
    process.exit(1)
}

// Express application
const app = express()

// HTTP server
const server = http.createServer(app)

// Socket.IO
const io = new socketIO.Server(server)

// Port
const PORT = process.env.PORT || config.port

// Global variables used by router.js and templates
global.IO = io
global.remoteURL = ""

// View engine
app.set("view engine", "html")
app.engine("html", tarkine.renderFile)

// Middleware
app.use(cookieParser())
app.use(express.urlencoded({ extended: false }))
app.use(express.static(path.join(__dirname, "public")))
app.use(express.json())

// Routes
app.use("/", require("./router"))

// Start server
server.listen(PORT, async () => {

    const localURL = `http://localhost:${PORT}`

    console.log(`LOCAL : ${localURL}`)

    try {

        // Start Cloudflare tunnel
        const tunnel = cloudflaredTunnel({
            "--url": localURL
        })

        global.remoteURL = await tunnel.url

        console.log(`REMOTE: ${global.remoteURL}`)

    } catch (error) {

        console.error("Cloudflare tunnel error:", error.message)

        console.log("Server is still running locally.")

    }

})

// Socket.IO connection events
io.on("connection", (socket) => {

    console.log("> Client connected:", socket.id)

    socket.on("disconnect", () => {
        console.log("> Client disconnected:", socket.id)
    })

})
