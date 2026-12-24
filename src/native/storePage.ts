// The iPhone app's page in the App Store. ⚠️ Apple gives the number when the app is created in App
// Store Connect, before the first upload: put it in here, scripts/check-ios-release.py asks for it.
const APPLE_ID = ''
export const STORE_PAGE = APPLE_ID ? `https://apps.apple.com/ch/app/id${APPLE_ID}` : null
