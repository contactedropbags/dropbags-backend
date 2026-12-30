const apiProvider = require("./keynius/providers/keyniusApiProvider");
const mockProvider = require("./keynius/providers/mockKeyniusProvider");

function getProviderName() {
  if (process.env.KEYNIUS_PROVIDER) {
    return process.env.KEYNIUS_PROVIDER.toLowerCase();
  }
  const env = (process.env.NODE_ENV || "").toLowerCase();
  if (env === "development" || env === "test") {
    return "mock";
  }
  return "api";
}

function getProvider() {
  return getProviderName() === "mock" ? mockProvider : apiProvider;
}

async function openLocker(lockerNumber) {
  return getProvider().openLocker(lockerNumber);
}

function getMockProvider() {
  if (getProviderName() !== "mock") {
    return null;
  }
  return mockProvider;
}

module.exports = {
  openLocker,
  getProviderName,
  getMockProvider
};
