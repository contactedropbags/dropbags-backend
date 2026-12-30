const express = require("express");
const router = express.Router();
const bookingController = require("../controllers/bookingController");

router.post("/bookings", bookingController.createBooking);

router.post("/close-locker", (req, res) => {
  return res.status(410).json({
    success: false,
    error: "ROUTE_DISABLED",
    message: "Route désactivée."
  });
});

module.exports = router;