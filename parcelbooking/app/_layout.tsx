/**
 * Root Layout
 * Handles navigation and authentication routing
 */

import { useEffect, useState, useCallback, useRef } from 'react';
import { Stack, useRouter, useSegments, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as Linking from 'expo-linking';
import 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { useAuthStore } from '../store/authStore';
import { useAuth } from '../hooks/useAuth';
import { Loader } from '../components/Loader';
import { View, Text } from 'react-native';
import { useOtaUpdate } from '../hooks/useOtaUpdate';
import { isExpoGo } from '../services/notificationService';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getCurrentPlace } from '../hooks/useCurrentCity';

// Keep the splash screen visible while we fetch resources
SplashScreen.preventAutoHideAsync();

const posthogProjectToken = process.env.EXPO_PUBLIC_POSTHOG_API_KEY;
const posthogHost = process.env.EXPO_PUBLIC_POSTHOG_HOST;

/**
 * PostHog is loaded, not imported.
 *
 * posthog-react-native brings four more native modules with it — expo-device,
 * expo-application, expo-file-system and expo-localization — and Expo's
 * requireNativeModule throws the moment one of them is missing from the binary,
 * at import time, before a single screen renders. A build made before analytics
 * was added contains none of them, and `runtimeVersion` follows the app version,
 * so every over-the-air update still reaches those installs. A static import
 * therefore turns a one-line JS change into a launch crash for everyone who has
 * not reinstalled.
 *
 * Analytics must never be able to do that. The require is allowed to fail and
 * the app runs without it; a build that does contain the modules picks it up
 * with no further change here.
 */
let PostHogProvider: React.ComponentType<any> | null = null;
let usePostHogSafe: () => any = () => null;
// Application Opened ek session me sirf ek baar. Guard module-level hai,
// component ref nahi: RootLayoutContent loading/updating ke early return par
// PostHogAnalytics unmount ho jata hai aur dobara mount par ref reset ho
// jata tha — ek hi second me 4 open event aa gaye the (2027-01-02 PostHog).
let applicationOpenedCaptured = false;
try {
  const ph = require('posthog-react-native');
  PostHogProvider = ph.PostHogProvider ?? null;
  if (typeof ph.usePostHog === 'function') usePostHogSafe = ph.usePostHog;
} catch (e) {
  console.warn('[analytics] PostHog is not in this build; continuing without it', e);
}

function PostHogAnalytics() {
  const posthog = usePostHogSafe();
  const pathname = usePathname();
  const user = useAuthStore((state) => state.user);
  const identifiedUserId = useRef<string | null>(null);
  // City person profile par bhi lagani hai, sirf event par nahi:
  // "Users by city" insight person property padhta hai, aur person-on-events
  // mode me purane event nahi badalte. Isliye city milte hi (cached ho ya
  // fresh) logged-in user ko identify karke city profile par set karte hain.
  const cityRef = useRef<string | null>(null);
  const userRef = useRef(user);
  userRef.current = user;

  const applyCity = useCallback(
    async (city: string) => {
      cityRef.current = city;
      try {
        await posthog.register({ city });
      } catch {
        // Analytics kabhi app nahi rokegi.
      }
      const currentUser = userRef.current;
      if (currentUser) {
        try {
          await posthog.identify(currentUser.id, {
            app_role: currentUser.role,
            city,
          });
          identifiedUserId.current = currentUser.id;
        } catch {
          // Analytics kabhi app nahi rokegi.
        }
      }
    },
    [posthog]
  );

  // City pehle, Application Opened baad me.
  //
  // Provider ka apna lifecycle event init par hi chala jata tha, city set
  // hone se pehle — isliye aadhe se zyada opens me city khali aati thi, aur
  // asal me city kahin register hoti hi nahi thi. Ab lifecycle autocapture
  // band hai (neeche options dekho) aur open yahan haath se jata hai:
  // pehle pichli save city super property me, phir event, phir taazi
  // location mile to city update. Super property hone se city har event
  // ke sath jati hai, sirf open ke sath nahi.
  useEffect(() => {
    if (!posthog || applicationOpenedCaptured) return;
    applicationOpenedCaptured = true;
    void (async () => {
      try {
        const raw = await AsyncStorage.getItem('pw_current_city_v1');
        const savedCity = raw ? JSON.parse(raw)?.city : null;
        if (savedCity) await applyCity(savedCity);
      } catch {
        // Cached city na mile to bhi open event jana chahiye.
      }
      try {
        await posthog.capture('Application Opened');
      } catch {
        // Analytics kabhi app nahi rokegi.
      }
      try {
        const fresh = await getCurrentPlace();
        if (fresh.city) await applyCity(fresh.city);
      } catch {
        // Permission na ho to cached city hi chalegi.
      }
    })();
  }, [posthog, applyCity]);

  useEffect(() => {
    if (pathname && posthog) {
      void posthog.screen(pathname);
    }
  }, [pathname, posthog]);

  useEffect(() => {
    if (!posthog) return;
    if (user) {
      // City pehle mil chuki ho to profile par wahi lagao; baad me fresh
      // city aaye to applyCity dobara identify karke update kar dega.
      void posthog.identify(user.id, {
        app_role: user.role,
        ...(cityRef.current ? { city: cityRef.current } : {}),
      });
      identifiedUserId.current = user.id;
    } else if (identifiedUserId.current !== null) {
      void posthog.reset();
      identifiedUserId.current = null;
    }
  }, [posthog, user]);

  return null;
}

function RootLayoutContent() {
  const router = useRouter();
  const segments = useSegments();
  const pathname = usePathname();
  const { user, isAuthenticated, loading } = useAuthStore();
  const { updating } = useOtaUpdate();
  const { checkAuthState } = useAuth();
  const [isReady, setIsReady] = useState(false);

  // Set up notification listeners early (before registration)
  useEffect(() => {
    // Skip if Expo Go
    if (isExpoGo()) {
      return;
    }

    let receivedSubscription: any = null;
    let responseSubscription: any = null;

    const setupListeners = async () => {
      try {
        const Notifications = await import("expo-notifications");
        
        // Listener for when notification is received while app is foregrounded
        receivedSubscription = Notifications.addNotificationReceivedListener(() => {
          // Notification received - handled silently
        });

        // Listener for when user taps on notification
        responseSubscription = Notifications.addNotificationResponseReceivedListener(() => {
          // Notification tapped - handled by navigation
        });
      } catch (error) {
        if (__DEV__) console.warn("[Notifications] Failed to set up listeners in _layout:", error);
      }
    };

    setupListeners();

    // Cleanup on unmount
    return () => {
      if (receivedSubscription) {
        receivedSubscription.remove();
      }
      if (responseSubscription) {
        responseSubscription.remove();
      }
    };
  }, []);

  // Handle deep links — empty path parcelbooking:/// goes to index (redirect)
  const handleDeepLink = useCallback((url: string) => {
    try {
      const parsed = Linking.parse(url);
      const scheme = parsed.scheme || "";
      const hostname = parsed.hostname || "";
      const path = parsed.path || "";
      const pathname = path;

      const isParcelBookingScheme =
        scheme === "parcelbooking" ||
        (scheme === "intent" && parsed.queryParams?.scheme === "parcelbooking");

      // Bare open: parcelbooking:/// or parcelbooking:// → let index redirect
      const emptyPath =
        (!hostname || hostname === "") &&
        (!path || path === "/" || path === "") &&
        (!pathname || pathname === "/" || pathname === "");
      if (isParcelBookingScheme && emptyPath) {
        return;
      }

      const isPaymentHost =
        hostname === "payment" || pathname?.includes("payment");

      if (isParcelBookingScheme && isPaymentHost) {
        const params = parsed.queryParams || {};
        const fullPath = path || pathname || "";

        if (fullPath.includes("success") || pathname?.includes("success")) {
          if (isAuthenticated && user) {
            const filteredParams = Object.entries(params).filter(
              ([key]) => key !== "scheme" && key !== "package"
            );
            const queryString = filteredParams
              .map(
                ([key, value]) =>
                  `${key}=${encodeURIComponent(String(value))}`
              )
              .join("&");
            router.replace(
              `/(customer)/payment/success?${queryString}` as any
            );
          }
        } else if (
          fullPath.includes("failed") ||
          pathname?.includes("failed")
        ) {
          if (isAuthenticated && user) {
            const filteredParams = Object.entries(params).filter(
              ([key]) => key !== "scheme" && key !== "package"
            );
            const queryString = filteredParams
              .map(
                ([key, value]) =>
                  `${key}=${encodeURIComponent(String(value))}`
              )
              .join("&");
            router.push(
              `/(customer)/booking/history?paymentFailed=true&${queryString}` as any
            );
          }
        }
      }
    } catch (error) {
      if (__DEV__) {
        console.error("[DeepLink] Error handling deep link:", error);
      }
    }
  }, [isAuthenticated, user, router]);

  useEffect(() => {
    const initAuth = async () => {
      await checkAuthState();
      // Wait a bit for router to be ready
      setTimeout(() => setIsReady(true), 100);
    };
    initAuth();
  }, []);

  // Handle deep links when app is opened from closed state
  useEffect(() => {
    if (!isReady) return;

    // Check if app was opened via deep link
    Linking.getInitialURL().then((url) => {
      if (url) {
        handleDeepLink(url);
      }
    }).catch((error) => {
      if (__DEV__) console.error('[DeepLink] Error getting initial URL:', error);
    });

    // Listen for deep links when app is already running
    const subscription = Linking.addEventListener('url', (event) => {
      handleDeepLink(event.url);
    });

    return () => {
      subscription.remove();
    };
  }, [isReady, isAuthenticated, user, handleDeepLink]);

  // Hide splash screen when app is ready
  useEffect(() => {
    if (isReady && !loading) {
      // Hide splash screen after a short delay to ensure smooth transition
      setTimeout(() => {
        SplashScreen.hideAsync().catch(() => {
          // Ignore errors if splash screen is already hidden
        });
      }, 500);
    }
  }, [isReady, loading]);

  useEffect(() => {
    // Don't navigate until router is ready and we've checked auth
    if (!isReady || loading || !segments) return;

    const currentSegment = segments[0];
    const inAuthGroup = currentSegment === 'login';
    const inCustomerGroup = currentSegment === '(customer)';

    if (!isAuthenticated && !inAuthGroup && pathname !== '/login' && !pathname.startsWith('/login')) {
      try {
        router.replace('/login' as any);
      } catch {}
    } else if (isAuthenticated && user) {
      if (inAuthGroup) {
        try {
          router.replace('/(customer)/(tabs)');
        } catch {}
      } else if (!inCustomerGroup && !inAuthGroup) {
        if (!pathname?.includes('payment/success') && !pathname?.includes('payment/')) {
          try {
            router.replace('/(customer)/(tabs)');
          } catch {}
        }
      }
    }
  }, [isAuthenticated, loading, segments, user, isReady, pathname]);

  // A newer bundle is downloading; the app reloads into it when it lands.
  if (updating) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', gap: 14 }}>
        <Loader fullScreen />
        <Text style={{ color: '#6B7280', fontSize: 14 }}>Updating app…</Text>
      </View>
    );
  }

  // Show loading while checking auth state
  if (loading && !isReady) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <Loader fullScreen />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <PostHogAnalytics />
      <Stack>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="login/index" options={{ headerShown: false }} />
        <Stack.Screen name="(customer)" options={{ headerShown: false }} />
      </Stack>
      <StatusBar style="auto" />
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  // Missing analytics configuration used to throw here. A throw in the root
  // layout is a white screen on launch, and EXPO_PUBLIC_* values are inlined at
  // bundle time — so one publish from a machine without them took the whole app
  // down. Losing analytics is not worth losing the app: warn and carry on.
  if (!PostHogProvider || !posthogProjectToken || !posthogHost) {
    if (!posthogProjectToken || !posthogHost) {
      console.warn(
        '[analytics] EXPO_PUBLIC_POSTHOG_API_KEY / EXPO_PUBLIC_POSTHOG_HOST are unset; running without analytics.'
      );
    }
    return <RootLayoutContent />;
  }

  // autocapture stays off: touch autocapture is noise, and the navigation
  // screen tracker would double-count the screens PostHogAnalytics already
  // reports by hand.
  //
  // Lifecycle autocapture bhi band hai: provider ka Application Opened init
  // par chala jata tha, city super property set hone se pehle, isliye opens
  // me city khali aati thi. PostHogAnalytics ab pehle cached city register
  // karke phir Application Opened haath se bhejta hai.
  return (
    <PostHogProvider
      projectToken={posthogProjectToken}
      options={{ host: posthogHost, captureAppLifecycleEvents: false }}
      autocapture={false}
    >
      <RootLayoutContent />
    </PostHogProvider>
  );
}
