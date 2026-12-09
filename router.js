
const express = require("express")
const router = express.Router()
const config = require("./config")

const TARGETS = {}
const lastGeocodeAt = {}
const geocodeInFlight = {}

// Prevent an old geocoding request from modifying a newer session
const geocodeGeneration = {}

function distanceMeters(lat1, lng1, lat2, lng2) {
    const toRad = (deg) => deg * Math.PI / 180
    const R = 6371000

    const dLat = toRad(lat2 - lat1)
    const dLng = toRad(lng2 - lng1)

    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) ** 2

    return 2 * R * Math.asin(Math.sqrt(a))
}

async function reverseGeocode(lat, lng) {
    try {
        const url = `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&format=json`

        const response = await fetch(url, {
            headers: {
                "User-Agent": "LiveLocationTracker/1.0 (educational demo)",
                "Accept": "application/json",
            },
        })

        if (!response.ok) return null

        const data = await response.json()
        return data.display_name || null

    } catch (error) {
        console.error("reverse geocode failed:", error.message)
        return null
    }
}

// HANDLE LOCATION UPDATES
async function handleLocationUpdate(req, res) {
    const {
        id,
        lat,
        lng,
        accuracy = null,
        altitude = null,
        altitudeAccuracy = null,
        speed = null,
        heading = null,
        timestamp = Date.now(),
    } = req.body

    if (
        typeof id !== "string" ||
        !id.trim() ||
        lat == null ||
        lng == null
    ) {
        return res.status(400).send("Missing id/lat/lng")
    }

    const latitude = Number(lat)
    const longitude = Number(lng)

    if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
    ) {
        return res.status(400).send("Invalid coordinates")
    }

    // A deleted target can be created again by its next update
    const isNew = TARGETS[id] == null

    if (isNew) {
        IO.emit("user-connected", id)
    }

    const previous = TARGETS[id] || {}
    const now = Date.now()

    const newAccuracy = accuracy == null
        ? Number.POSITIVE_INFINITY
        : Number(accuracy)

    const prevAccuracy = previous.accuracy == null
        ? Number.POSITIVE_INFINITY
        : Number(previous.accuracy)

    // Ignore impossible GPS jumps
    if (
        previous.lat != null &&
        previous.lng != null &&
        previous.updatedAt
    ) {
        const movedMeters = distanceMeters(
            previous.lat,
            previous.lng,
            latitude,
            longitude
        )

        const elapsedSec = Math.max(
            0.001,
            (now - previous.updatedAt) / 1000
        )

        const impliedSpeedKmh = (movedMeters / elapsedSec) * 3.6

        const betterGpsFix =
            newAccuracy <= 100 &&
            newAccuracy < prevAccuracy * 0.5

        const replacingCoarseFix =
            prevAccuracy >= 500 &&
            newAccuracy <= 150

        if (
            movedMeters > 2000 &&
            impliedSpeedKmh > 300 &&
            !betterGpsFix &&
            !replacingCoarseFix
        ) {
            console.log(
                `> ${id} - ignored jump ${movedMeters.toFixed(0)}m @ ${impliedSpeedKmh.toFixed(0)} km/h (±${newAccuracy}m)`
            )

            return res.send("IGNORED")
        }
    }

    // Prefer precise GPS fixes over coarse network guesses
    if (
        previous.lat != null &&
        prevAccuracy <= 100 &&
        newAccuracy >= 500 &&
        distanceMeters(
            previous.lat,
            previous.lng,
            latitude,
            longitude
        ) > 500
    ) {
        console.log(`> ${id} - ignored coarse override (±${newAccuracy}m)`)
        return res.send("IGNORED")
    }

    const movedMeters = previous.lat != null
        ? distanceMeters(
            previous.lat,
            previous.lng,
            latitude,
            longitude
        )
        : Infinity

    // Keep existing address if movement is small
    const keepAddress = previous.address && movedMeters < 200

    const payload = {
        id,
        lat: latitude,
        lng: longitude,
        accuracy,
        altitude,
        altitudeAccuracy,
        speed,
        heading,
        timestamp,
        address: keepAddress ? previous.address : null,
        updatedAt: now,
    }

    TARGETS[id] = payload

    // Send updated location to connected clients
    IO.emit("map-data", payload)

    res.send("OK")

    const accLabel = accuracy != null
        ? ` ±${Number(accuracy).toFixed(0)}m`
        : ""

    console.log(
        `> ${id} - ${latitude}, ${longitude}${accLabel} | ${payload.address || "address pending"}`
    )

    // Reverse geocoding
    const shouldGeocode =
        !payload.address ||
        !lastGeocodeAt[id] ||
        (now - lastGeocodeAt[id] > 30000) ||
        movedMeters > 200

    if (!shouldGeocode || geocodeInFlight[id]) return

    lastGeocodeAt[id] = now
    geocodeInFlight[id] = true

    const generation = geocodeGeneration[id] || 0

    try {
        const address = await reverseGeocode(latitude, longitude)

        // Do not update a deleted or replaced target
        if (
            !address ||
            !TARGETS[id] ||
            (geocodeGeneration[id] || 0) !== generation
        ) {
            return
        }

        // Ensure location has not moved significantly
        const stillClose = distanceMeters(
            TARGETS[id].lat,
            TARGETS[id].lng,
            latitude,
            longitude
        ) < 300

        if (!stillClose) return

        TARGETS[id] = {
            ...TARGETS[id],
            address
        }

        IO.emit("map-data", TARGETS[id])

        console.log(`> ${id} - address: ${address}`)

    } finally {
        geocodeInFlight[id] = false
    }
}


// LOGIN PAGE
router.route("/login").get((req, res) => {
    res.render("login")

}).post((req, res) => {
    const { username, password } = req.body

    if (
        config.username === username &&
        config.password === password
    ) {
        res.cookie("token", config.token, {
            maxAge: 1000000 * 100000
        })
    }

    res.redirect("/")
})


// LOCATION TRACKING ENDPOINT
router.route("/aqi-demo")
    .get((req, res) => {
        res.render("aqi-demo")
    })
    .post(handleLocationUpdate)


// AUTHENTICATION MIDDLEWARE
router.use(function checkToken(req, res, next) {
    const token = req.cookies.token

    if (token != null && token === config.token) {
        next()
    } else {
        res.clearCookie("token").redirect("/login")
    }
})


// DELETE SESSION - TEMPORARY REMOVAL
router.delete("/delete", (req, res) => {
    const id = req.query.id

    if (!id || typeof id !== "string") {
        return res.status(400).json({
            success: false,
            message: "Session ID is required"
        })
    }

    if (!Object.prototype.hasOwnProperty.call(TARGETS, id)) {
        return res.status(404).json({
            success: false,
            message: "Session not found"
        })
    }

    // Invalidate any pending geocoding request
    geocodeGeneration[id] = (geocodeGeneration[id] || 0) + 1

    // Remove target from active dashboard data
    delete TARGETS[id]

    // Clear geocoding cache
    delete lastGeocodeAt[id]

    // Notify all connected dashboard clients
    IO.emit("target-deleted", id)

    console.log(`> Session temporarily removed: ${id}`)

    return res.json({
        success: true,
        message: "Session removed successfully"
    })
})


// HOME PAGE
router.route("/").get((req, res) => {
    res.render("home", {
        TARGETS
    })
})


// MAP PAGE
router.route("/map").get((req, res) => {
    const { id } = req.query
    const target = TARGETS[id] || null

    res.render("map", {
        data: JSON.stringify(target)
    })
})


module.exports = router
