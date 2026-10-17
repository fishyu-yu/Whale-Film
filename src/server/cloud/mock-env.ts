// The mock cloud account exists so the QR flow, folder picker, sync and
// source switching can be developed and tested without an external drive. It
// is clearly labelled "测试模拟" everywhere and can never run in production.
export function mockCloudEnabled(): boolean {
  return process.env.CLOUD_MOCK_AUTH === "true" && process.env.NODE_ENV !== "production";
}
