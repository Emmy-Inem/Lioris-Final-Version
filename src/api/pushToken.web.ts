// Web only: keeps expo-notifications out of the web __common bundle.
export async function currentDevicePushToken(): Promise<string | null> {
  return null;
}
