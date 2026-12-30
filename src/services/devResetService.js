const supabase = require("../config/supabase");
const lockerService = require("./lockerService");
const mockAkuvox = require("./accessControl/providers/mockProvider");
const keyniusService = require("./keyniusService");

const DEV_EMAIL_PREFIX = "dev-test-";

async function resetDevEnvironment() {
  const { data: devBookings, error: selectError } = await supabase
    .from("bookings")
    .select("id, locker_id, locker_number")
    .like("email", `${DEV_EMAIL_PREFIX}%`);

  if (selectError) {
    throw new Error(selectError.message);
  }

  for (const booking of devBookings || []) {
    const lockerRef = booking.locker_id || booking.locker_number;
    if (lockerRef) {
      await lockerService.releaseLocker(lockerRef, { bookingId: booking.id });
    }
  }

  mockAkuvox.resetDoor();
  keyniusService.getMockProvider()?.resetAll();

  const { error, count } = await supabase
    .from("bookings")
    .delete({ count: "exact" })
    .like("email", `${DEV_EMAIL_PREFIX}%`);

  if (error) {
    throw new Error(error.message);
  }

  return {
    success: true,
    message: "Dev environment reset",
    deletedBookings: count ?? 0,
  };
}

module.exports = {
  resetDevEnvironment,
  DEV_EMAIL_PREFIX,
};
