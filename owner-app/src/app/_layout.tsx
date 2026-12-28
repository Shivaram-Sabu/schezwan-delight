import { useEffect, useState } from 'react';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { ActivityIndicator, Image, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { onAuthStateChanged, User } from 'firebase/auth';

import { AnimatedSplashOverlay } from '@/components/animated-icon';
import { OwnerLoginScreen } from '@/components/OwnerLoginScreen';
import { auth } from '../../firebaseConfig';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <AnimatedSplashOverlay />

      {!authReady ? (
        <View style={styles.loadingContainer}>
          <Image
            source={require('../../assets/logo-transparent.png')}
            style={styles.loadingLogo}
            resizeMode="contain"
          />
          <ActivityIndicator size="large" color="#B82A2B" style={styles.spinner} />
          <Text style={styles.loadingText}>Checking session...</Text>
        </View>
      ) : !user ? (
        <OwnerLoginScreen />
      ) : (
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="menu" />
          <Stack.Screen name="analytics" />
          <Stack.Screen name="history" />
          <Stack.Screen name="printer" />
          <Stack.Screen name="pos" />
        </Stack>
      )}
    </ThemeProvider>
  );
}

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    backgroundColor: '#FEFBEF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingLogo: {
    width: 72,
    height: 72,
    marginBottom: 16,
  },
  spinner: {
    marginBottom: 10,
  },
  loadingText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#64748b',
  },
});
