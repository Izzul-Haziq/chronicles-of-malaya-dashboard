// public/firebase.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { connectAuthEmulator, getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { connectFirestoreEmulator, getFirestore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { connectFunctionsEmulator, getFunctions } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js";

// Paste your firebaseConfig object here
const firebaseConfig = {
  apiKey: "AIzaSyAUxqPtM7NJaJ4bC7I1_nH0pQb_xc_7ZBE",
  authDomain: "chronicles-of-malaya.firebaseapp.com",
  projectId: "chronicles-of-malaya",
  storageBucket: "chronicles-of-malaya.firebasestorage.app",
  messagingSenderId: "45526181106",
  appId: "1:45526181106:web:5d4a17750b91e8e265dc6b",
  measurementId: "G-WKQFGLPFZJ"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

// Export the services you will use in your other files
export const auth = getAuth(app);
export const db = getFirestore(app);
// Region must match REGION in functions/index.js.
export const functions = getFunctions(app, "asia-southeast1");

// Local development only: open the site as http://localhost:5000/?emulators=1
// while `firebase emulators:start --only auth,firestore,functions` is running.
// The hostname check keeps this from ever pointing the deployed site at localhost.
const emulatorHosts = ["localhost", "127.0.0.1"];
if (emulatorHosts.includes(window.location.hostname) && new URLSearchParams(window.location.search).has("emulators")) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}
