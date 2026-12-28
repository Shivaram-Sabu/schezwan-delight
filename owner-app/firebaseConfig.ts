import { Platform } from 'react-native';
import { initializeApp } from 'firebase/app';
import { Auth, getAuth, initializeAuth } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSyBBRt5-O1_QnhRDIBr_-suOtCswzK_V6yM",
  authDomain: "schezwan-delight.firebaseapp.com",
  projectId: "schezwan-delight",
  storageBucket: "schezwan-delight.appspot.com",
  messagingSenderId: "225040509981",
  appId: "1:225040509981:web:2da2bc83187de58ebf6af4"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);

export const db = initializeFirestore(app, {
  localCache: persistentLocalCache()
});

const initPersistentAuth = (): Auth => {
  if (Platform.OS === 'web') {
    return getAuth(app);
  }

  try {
    // Firebase v9.23 exports getReactNativePersistence from 'firebase/auth/react-native'
    const AsyncStorage =
      require('@react-native-async-storage/async-storage').default ??
      require('@react-native-async-storage/async-storage');
    const { getReactNativePersistence } =
      require('firebase/auth/react-native') as typeof import('firebase/auth/react-native');

    return initializeAuth(app, {
      persistence: getReactNativePersistence(AsyncStorage),
    });
  } catch {
    // Safe fallback if Auth is already initialized (e.g. Fast Refresh)
    return getAuth(app);
  }
};

export const auth = initPersistentAuth();
