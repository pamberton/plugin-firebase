export {
  getAppCheckTokenHeader,
  type InitAppCheckOptions,
  initFirebaseAppCheck,
} from '../app-check/client.js'
export { BeforeLogin } from '../components/BeforeLogin.js'
export type { BeforeLoginProps, SSOProvider } from '../components/BeforeLogin.js'
export {
  auth,
  firebaseApp,
  googleProvider,
  refreshFirebaseIdToken,
} from '../lib/firebase-client.js'
