import { installPlayerProfile } from "./player-profile.js";
  // Import the functions you need from the SDKs you need
  import { initializeApp } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-app.js";
  import { getAnalytics } from "https://www.gstatic.com/firebasejs/12.18.0/firebase-analytics.js";
 import {getAuth,createUserWithEmailAndPassword,signInWithEmailAndPassword,onAuthStateChanged,signOut,GoogleAuthProvider,signInWithPopup} from "https://www.gstatic.com/firebasejs/12.18.0/firebase-auth.js";


  // TODO: Add SDKs for Firebase products that you want to use
  // https://firebase.google.com/docs/web/setup#available-libraries

  // Your web app's Firebase configuration
  // For Firebase JS SDK v7.20.0 and later, measurementId is optional
  const firebaseConfig = {
    apiKey: "AIzaSyABEqaMPC0ecFisM5BqAd87WEUPPprO4GU",
    authDomain: "nihl-predictions.firebaseapp.com",
    projectId: "nihl-predictions",
    storageBucket: "nihl-predictions.firebasestorage.app",
    messagingSenderId: "15622975420",
    appId: "1:15622975420:web:3ec4ffef73abdc444a85b9",
    measurementId: "G-JC7DC4HF9F"
  };

  // Initialize Firebase
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const googleProvider = new GoogleAuthProvider();
  const analytics = getAnalytics(app);
const signInBtn = document.getElementById("signInBtn");
const signOutBtn = document.getElementById("signOutBtn");
const signInModal = document.getElementById("signInModal");
const closeModal = document.getElementById("closeModal");
const profile = installPlayerProfile(app, auth);

signInBtn.addEventListener("click", () => {
signInModal.classList.add("show");
});

closeModal.addEventListener("click", () => {
signInModal.classList.remove("show");
});
const registerBtn = document.getElementById("registerBtn");
const emailInput = document.getElementById("email");
const passwordInput = document.getElementById("password");
const emailSignInBtn = document.getElementById("emailSignInBtn");

registerBtn.addEventListener("click", async () => {
const email = emailInput.value;
const password = passwordInput.value;

if (!email || !password) {
alert("Please enter an email address and password.");
return;
}

try {
const result = await createUserWithEmailAndPassword(auth, email, password);

alert("Account created successfully!");
signInModal.classList.remove("show");
await profile.offerName(result.user);
} catch (error) {
alert(error.message);
}
});
emailSignInBtn.addEventListener("click", async () => {
const email = emailInput.value;
const password = passwordInput.value;

if (!email || !password) {
alert("Please enter your email address and password.");
return;
}

try {
const result = await signInWithEmailAndPassword(auth, email, password);

alert("Signed in successfully!");
signInModal.classList.remove("show");
await profile.offerName(result.user);
} catch (error) {
alert("Unable to sign in. Check your email and password.");
}
});
onAuthStateChanged(auth, (user) => {
profile.sync(user);
if (user) {

signInBtn.style.display = "none";
signOutBtn.style.display = "inline-block";
} else {

signInBtn.style.display = "inline-block";
signOutBtn.style.display = "none";
}
});

signOutBtn.addEventListener("click", async () => {
try {
await signOut(auth);
alert("Signed out successfully!");
} catch (error) {
alert("Unable to sign out.");
}
});
const googleSignInBtn = document.getElementById("googleSignInBtn");

googleSignInBtn.addEventListener("click", async () => {
try {
const result = await signInWithPopup(auth, googleProvider);
signInModal.classList.remove("show");
await profile.offerName(result.user);
} catch (error) {
alert("Google sign-in failed: " + error.message);
}
});