// Firebase web app settings for Conserve Secret Santa.
// These values are public by design; the Realtime Database rules protect the data.
export const firebaseConfig = {
  apiKey: "AIzaSyALyHZlxbjzVjA2-5Ap3Hrrn0zaWcnQm6s",
  authDomain: "conserve-secret-santa.firebaseapp.com",
  databaseURL: "https://conserve-secret-santa-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "conserve-secret-santa",
  storageBucket: "conserve-secret-santa.firebasestorage.app",
  messagingSenderId: "1090596026123",
  appId: "1:1090596026123:web:18131113bc0b25e964d40e"
};

// Optional: GIF search. Create a free key at https://developers.giphy.com/dashboard/
// (choose "API", not "SDK"), then paste it between the quotes. Leave it empty to
// allow only uploaded GIFs.
export const giphyKey = "EUM7f7VVnLrKaaKCy3r55Q3Tw3PIY2Jz";

// Team size shown in "X of 65 team members joined". This is only a display number:
// anyone with the link can still join.
export const teamSize = 65;
