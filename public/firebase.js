// public/firebase.js
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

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