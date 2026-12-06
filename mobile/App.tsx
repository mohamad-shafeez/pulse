import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import {
  CallState,
  Listener,
  endCallApi,
  getListeners,
  getWallet,
  requestOtp,
  sendHeartbeatApi,
  startCallApi,
  topUpWallet,
  verifyOtp,
} from './src/api';

const HEARTBEAT_INTERVAL_MS = 15_000; // 15 seconds per spec
const USE_NATIVE_DRIVER = Platform.OS !== 'web';

// Warm editorial light palette (linen paper, deep charcoal ink, terracotta coral accent)
const COLORS = {
  canvas: '#FAF8F5',
  surface: '#FFFFFF',
  surfaceSoft: '#F3EFE9',
  border: '#E6E0D6',
  ink: '#1A1917',
  inkMuted: '#6E6A63',
  accent: '#D95D39',
  accentSoft: '#FDEEE9',
  live: '#15803D',
  liveSoft: '#EAF7EE',
  danger: '#B91C1C',
  dangerSoft: '#FEE2E2',
};

function formatTime(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  // Server URL (use laptop LAN IP when testing on physical phone via Expo Go)
  const [apiUrl, setApiUrl] = useState('http://localhost:4000');

  // Auth state
  const [phone, setPhone] = useState('+910000000001');
  const [otpInput, setOtpInput] = useState('');
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);

  // Wallet & Listener state
  const [balance, setBalance] = useState<number>(0);
  const [listener, setListener] = useState<Listener | null>(null);

  // Active & Ended Call state (server is the single source of truth)
  const [activeCall, setActiveCall] = useState<CallState | null>(null);
  const [displaySeconds, setDisplaySeconds] = useState<number>(0);
  const [endedSummary, setEndedSummary] = useState<CallState | null>(null);
  const [lastSyncText, setLastSyncText] = useState<string>('');

  // UI flags
  const [loading, setLoading] = useState(false);
  const [startingCall, setStartingCall] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ref prevents double-tap race before React re-renders
  const callStartLockRef = useRef(false);

  // Native animations: smooth screen entrance, live call pulse ring, heartbeat sync flash
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const pulseScale = useRef(new Animated.Value(1)).current;
  const pulseOpacity = useRef(new Animated.Value(0.45)).current;
  const syncFlash = useRef(new Animated.Value(1)).current;

  const currentScreen = !token
    ? 'login'
    : activeCall
      ? 'call'
      : endedSummary
        ? 'summary'
        : 'wallet';

  useEffect(() => {
    fadeAnim.setValue(0);
    Animated.timing(fadeAnim, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start();
  }, [currentScreen, fadeAnim]);

  useEffect(() => {
    if (currentScreen !== 'call') {
      pulseScale.setValue(1);
      pulseOpacity.setValue(0);
      return;
    }

    const ripple = Animated.loop(
      Animated.parallel([
        Animated.timing(pulseScale, {
          toValue: 1.55,
          duration: 1800,
          easing: Easing.out(Easing.ease),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.sequence([
          Animated.timing(pulseOpacity, {
            toValue: 0.42,
            duration: 200,
            useNativeDriver: USE_NATIVE_DRIVER,
          }),
          Animated.timing(pulseOpacity, {
            toValue: 0,
            duration: 1600,
            useNativeDriver: USE_NATIVE_DRIVER,
          }),
        ]),
      ])
    );
    ripple.start();
    return () => ripple.stop();
  }, [currentScreen, pulseScale, pulseOpacity]);

  function triggerSyncPulse() {
    Animated.sequence([
      Animated.timing(syncFlash, {
        toValue: 0.35,
        duration: 140,
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
      Animated.timing(syncFlash, {
        toValue: 1,
        duration: 220,
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
    ]).start();
  }

  async function handleRequestOtp() {
    setError(null);
    setLoading(true);
    try {
      const res = await requestOtp(apiUrl, phone);
      setDevOtp(res.dev_otp);
      setOtpInput(res.dev_otp);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to request OTP');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp() {
    setError(null);
    setLoading(true);
    try {
      const res = await verifyOtp(apiUrl, phone, otpInput);
      setToken(res.token);
      setBalance(res.user.balance);
      const listRes = await getListeners(apiUrl, res.token);
      if (listRes.listeners.length > 0) {
        setListener(listRes.listeners[0]);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'OTP verification failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleTopUp(amount: number) {
    if (!token) return;
    setError(null);
    setLoading(true);
    try {
      const res = await topUpWallet(apiUrl, token, amount);
      setBalance(res.balance);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Top-up failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleStartCall() {
    if (!token || !listener) return;
    if (callStartLockRef.current) return;
    callStartLockRef.current = true;
    setStartingCall(true);
    setError(null);
    setEndedSummary(null);

    try {
      const idempotencyKey = `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await startCallApi(apiUrl, token, listener.id, idempotencyKey);
      setActiveCall(res);
      setBalance(res.remaining_balance);
      setDisplaySeconds(res.elapsed_seconds);
      setLastSyncText('Synced on connect • Minute 1 billed');
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not start call');
    } finally {
      callStartLockRef.current = false;
      setStartingCall(false);
    }
  }

  async function handleEndCall() {
    if (!token || !activeCall) return;
    setLoading(true);
    setError(null);
    try {
      const res = await endCallApi(apiUrl, token, activeCall.call.id);
      setBalance(res.remaining_balance);
      setActiveCall(null);
      setEndedSummary(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to end call');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!activeCall || activeCall.status !== 'ACTIVE') return;
    const ticker = setInterval(() => {
      setDisplaySeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(ticker);
  }, [activeCall?.call.id, activeCall?.status]);

  useEffect(() => {
    if (!token || !activeCall || activeCall.status !== 'ACTIVE') return;
    const callId = activeCall.call.id;

    const timer = setInterval(async () => {
      try {
        const res = await sendHeartbeatApi(apiUrl, token, callId);
        setBalance(res.remaining_balance);
        setDisplaySeconds(res.elapsed_seconds);
        triggerSyncPulse();
        setLastSyncText(
          `Server synced at ${formatTime(res.elapsed_seconds)} • ₹${res.remaining_balance} left`
        );

        if (res.status === 'ENDED') {
          setActiveCall(null);
          setEndedSummary(res);
        } else {
          setActiveCall(res);
        }
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'Heartbeat failed');
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [token, apiUrl, activeCall?.call.id, activeCall?.status]);

  async function handleBackToWallet() {
    setEndedSummary(null);
    if (token) {
      try {
        const w = await getWallet(apiUrl, token);
        setBalance(w.balance);
      } catch {
        // Keep last server-returned balance
      }
    }
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.shell}>
          <View style={styles.header}>
            <View style={styles.brandRow}>
              <View style={styles.brandDot} />
              <Text style={styles.brandName}>Pulse</Text>
            </View>
            <Text style={styles.tagline}>Pay-per-minute audio • ₹1 / started min</Text>
          </View>

          {error && (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          <Animated.View style={{ opacity: fadeAnim }}>
            {currentScreen === 'login' && (
              <View style={styles.card}>
                <Text style={styles.cardHeading}>Sign in with OTP</Text>
                <Text style={styles.helper}>
                  Mock SMS mode — the 6-digit code appears below and in the server console.
                </Text>

                <Text style={styles.label}>Backend URL</Text>
                <TextInput
                  style={styles.input}
                  value={apiUrl}
                  onChangeText={setApiUrl}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="http://localhost:4000"
                  placeholderTextColor={COLORS.inkMuted}
                />

                <Text style={styles.label}>Phone Number</Text>
                <TextInput
                  style={styles.input}
                  value={phone}
                  onChangeText={setPhone}
                  keyboardType="phone-pad"
                  placeholderTextColor={COLORS.inkMuted}
                />

                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={handleRequestOtp}
                  disabled={loading}
                  activeOpacity={0.8}
                >
                  <Text style={styles.secondaryBtnText}>
                    {loading ? 'Sending...' : 'Send Mock OTP'}
                  </Text>
                </TouchableOpacity>

                {devOtp && (
                  <View style={styles.otpPill}>
                    <Text style={styles.otpPillLabel}>DEV OTP</Text>
                    <Text style={styles.otpPillCode}>{devOtp}</Text>
                  </View>
                )}

                <Text style={styles.label}>Verification Code</Text>
                <TextInput
                  style={styles.input}
                  value={otpInput}
                  onChangeText={setOtpInput}
                  keyboardType="number-pad"
                  placeholder="Enter 6-digit code"
                  placeholderTextColor={COLORS.inkMuted}
                />

                <TouchableOpacity
                  style={[styles.primaryBtn, (!otpInput || loading) && styles.btnDisabled]}
                  onPress={handleVerifyOtp}
                  disabled={loading || !otpInput}
                  activeOpacity={0.85}
                >
                  <Text style={styles.primaryBtnText}>Verify & Continue</Text>
                </TouchableOpacity>
              </View>
            )}

            {currentScreen === 'wallet' && (
              <View style={styles.card}>
                <View style={styles.topMetaRow}>
                  <Text style={styles.metaLabel}>CALLER ACCOUNT</Text>
                  <Text style={styles.metaPhone}>{phone}</Text>
                </View>

                <View style={styles.walletPanel}>
                  <Text style={styles.walletCaption}>Available Wallet Balance</Text>
                  <Text style={styles.walletFigure}>₹{balance}</Text>
                  <Text style={styles.walletSub}>
                    {balance === 0
                      ? 'Top up at least ₹1 to start a call'
                      : `Covers up to ${balance} started ${balance === 1 ? 'minute' : 'minutes'}`}
                  </Text>
                </View>

                <Text style={styles.label}>Quick Mock Top-Up</Text>
                <View style={styles.chipRow}>
                  {[1, 2, 5].map((amt) => (
                    <TouchableOpacity
                      key={amt}
                      style={styles.topUpChip}
                      onPress={() => handleTopUp(amt)}
                      disabled={loading}
                      activeOpacity={0.75}
                    >
                      <Text style={styles.topUpChipText}>+ ₹{amt}</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                <View style={styles.divider} />

                <Text style={styles.label}>Available Listener</Text>
                <View style={styles.listenerRow}>
                  <View style={styles.avatar}>
                    <Text style={styles.avatarLetter}>
                      {(listener?.name ?? 'A')[0]}
                    </Text>
                  </View>
                  <View style={styles.listenerInfo}>
                    <Text style={styles.listenerName}>{listener?.name ?? 'Asha'}</Text>
                    <Text style={styles.listenerMeta}>Online • Auto-accepts • ₹1/min</Text>
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.callActionBtn,
                      (startingCall || balance < 1) && styles.btnDisabled,
                    ]}
                    onPress={handleStartCall}
                    disabled={startingCall}
                    activeOpacity={0.85}
                  >
                    {startingCall ? (
                      <ActivityIndicator color="#FFFFFF" size="small" />
                    ) : (
                      <Text style={styles.callActionText}>Call</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {currentScreen === 'call' && activeCall && (
              <View style={styles.card}>
                <View style={styles.livePill}>
                  <View style={styles.liveDot} />
                  <Text style={styles.livePillText}>CONNECTED • MOCK AUDIO</Text>
                </View>

                <View style={styles.pulseCenter}>
                  <Animated.View
                    style={[
                      styles.pulseRing,
                      {
                        transform: [{ scale: pulseScale }],
                        opacity: pulseOpacity,
                      },
                    ]}
                  />
                  <View style={styles.callAvatar}>
                    <Text style={styles.callAvatarLetter}>
                      {(listener?.name ?? 'A')[0]}
                    </Text>
                  </View>
                </View>

                <Text style={styles.callName}>{listener?.name ?? 'Asha'}</Text>
                <Text style={styles.timer}>{formatTime(displaySeconds)}</Text>

                <View style={styles.metricsRow}>
                  <View style={styles.metricBox}>
                    <Text style={styles.metricLabel}>Remaining</Text>
                    <Text style={styles.metricValue}>₹{activeCall.remaining_balance}</Text>
                  </View>
                  <View style={styles.metricBox}>
                    <Text style={styles.metricLabel}>Billed</Text>
                    <Text style={styles.metricValue}>₹{activeCall.total_charged}</Text>
                  </View>
                </View>

                <Animated.View style={[styles.syncStrip, { opacity: syncFlash }]}>
                  <Text style={styles.syncText}>
                    {lastSyncText} (heartbeat every 15s)
                  </Text>
                </Animated.View>

                <TouchableOpacity
                  style={styles.endBtn}
                  onPress={handleEndCall}
                  disabled={loading}
                  activeOpacity={0.85}
                >
                  <Text style={styles.endBtnText}>End Call</Text>
                </TouchableOpacity>
              </View>
            )}

            {currentScreen === 'summary' && endedSummary && (
              <View style={styles.card}>
                <Text style={styles.cardHeading}>Call Summary</Text>
                <Text style={styles.helper}>
                  {endedSummary.call.end_reason === 'INSUFFICIENT_BALANCE'
                    ? 'Auto-ended by server when wallet balance reached ₹0 (no extra debit).'
                    : 'Call ended cleanly by caller.'}
                </Text>

                <View style={styles.metricsRow}>
                  <View style={styles.metricBox}>
                    <Text style={styles.metricLabel}>Duration</Text>
                    <Text style={styles.metricValue}>
                      {formatTime(endedSummary.elapsed_seconds)}
                    </Text>
                  </View>
                  <View style={styles.metricBox}>
                    <Text style={styles.metricLabel}>Charged</Text>
                    <Text style={styles.metricValue}>₹{endedSummary.total_charged}</Text>
                  </View>
                  <View style={styles.metricBox}>
                    <Text style={styles.metricLabel}>Balance</Text>
                    <Text style={styles.metricValue}>₹{endedSummary.remaining_balance}</Text>
                  </View>
                </View>

                <TouchableOpacity
                  style={styles.primaryBtn}
                  onPress={handleBackToWallet}
                  activeOpacity={0.85}
                >
                  <Text style={styles.primaryBtnText}>Back to Wallet</Text>
                </TouchableOpacity>
              </View>
            )}
          </Animated.View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: COLORS.canvas },
  scroll: { flexGrow: 1, paddingHorizontal: 20, paddingVertical: 32, alignItems: 'center' },
  shell: { width: '100%', maxWidth: 440 },
  header: { alignItems: 'center', marginBottom: 24 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  brandDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: COLORS.accent,
  },
  brandName: {
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: -0.6,
    color: COLORS.ink,
  },
  tagline: { fontSize: 13, color: COLORS.inkMuted, marginTop: 4 },
  errorBanner: {
    backgroundColor: COLORS.dangerSoft,
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  errorText: { color: COLORS.danger, fontSize: 13, fontWeight: '600', textAlign: 'center' },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 22,
    borderWidth: 1,
    borderColor: COLORS.border,
    shadowColor: '#1A1917',
    shadowOpacity: 0.05,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 2,
  },
  cardHeading: { fontSize: 20, fontWeight: '700', color: COLORS.ink },
  helper: { fontSize: 13, color: COLORS.inkMuted, marginTop: 4, lineHeight: 19 },
  label: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: COLORS.inkMuted,
    marginTop: 16,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: COLORS.ink,
    backgroundColor: COLORS.canvas,
  },
  primaryBtn: {
    backgroundColor: COLORS.accent,
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 18,
  },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
  secondaryBtn: {
    backgroundColor: COLORS.surfaceSoft,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 14,
  },
  secondaryBtnText: { color: COLORS.ink, fontWeight: '700', fontSize: 14 },
  btnDisabled: { opacity: 0.45 },
  otpPill: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.accentSoft,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginTop: 14,
  },
  otpPillLabel: { fontSize: 11, fontWeight: '800', color: COLORS.accent, letterSpacing: 0.8 },
  otpPillCode: { fontSize: 18, fontWeight: '800', color: COLORS.ink, letterSpacing: 2 },
  topMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  metaLabel: { fontSize: 11, fontWeight: '700', color: COLORS.inkMuted, letterSpacing: 0.6 },
  metaPhone: { fontSize: 13, fontWeight: '600', color: COLORS.ink },
  walletPanel: {
    backgroundColor: COLORS.canvas,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 16,
    paddingVertical: 20,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  walletCaption: { fontSize: 12, fontWeight: '600', color: COLORS.inkMuted },
  walletFigure: { fontSize: 42, fontWeight: '800', color: COLORS.ink, marginVertical: 4 },
  walletSub: { fontSize: 12, color: COLORS.inkMuted },
  chipRow: { flexDirection: 'row', gap: 10 },
  topUpChip: {
    flex: 1,
    backgroundColor: COLORS.surfaceSoft,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
  topUpChipText: { fontSize: 15, fontWeight: '700', color: COLORS.ink },
  divider: { height: 1, backgroundColor: COLORS.border, marginVertical: 20 },
  listenerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.canvas,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    padding: 12,
    gap: 12,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: COLORS.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: { fontSize: 18, fontWeight: '800', color: COLORS.accent },
  listenerInfo: { flex: 1 },
  listenerName: { fontSize: 16, fontWeight: '700', color: COLORS.ink },
  listenerMeta: { fontSize: 12, color: COLORS.inkMuted, marginTop: 2 },
  callActionBtn: {
    backgroundColor: COLORS.live,
    paddingVertical: 10,
    paddingHorizontal: 20,
    borderRadius: 10,
  },
  callActionText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    backgroundColor: COLORS.liveSoft,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    gap: 6,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.live },
  livePillText: { fontSize: 11, fontWeight: '800', color: COLORS.live, letterSpacing: 0.6 },
  pulseCenter: {
    alignItems: 'center',
    justifyContent: 'center',
    height: 110,
    marginTop: 14,
  },
  pulseRing: {
    position: 'absolute',
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: COLORS.accent,
  },
  callAvatar: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: COLORS.accentSoft,
    borderWidth: 2,
    borderColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  callAvatarLetter: { fontSize: 30, fontWeight: '800', color: COLORS.accent },
  callName: {
    fontSize: 22,
    fontWeight: '700',
    color: COLORS.ink,
    textAlign: 'center',
  },
  timer: {
    fontSize: 48,
    fontWeight: '800',
    color: COLORS.ink,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
    marginVertical: 10,
  },
  metricsRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  metricBox: {
    flex: 1,
    backgroundColor: COLORS.canvas,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  metricLabel: { fontSize: 11, fontWeight: '600', color: COLORS.inkMuted },
  metricValue: { fontSize: 20, fontWeight: '800', color: COLORS.ink, marginTop: 3 },
  syncStrip: {
    backgroundColor: COLORS.surfaceSoft,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginTop: 14,
  },
  syncText: { fontSize: 12, color: COLORS.inkMuted, textAlign: 'center' },
  endBtn: {
    backgroundColor: COLORS.danger,
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 18,
  },
  endBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 15 },
});
