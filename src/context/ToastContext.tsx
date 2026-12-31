import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from 'react';
import { Animated, Pressable, StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { AppText } from '@/components/AppText';
import { useTheme } from '@/theme/ThemeProvider';
import { useResponsive } from '@/hooks/useResponsive';
import { haptics } from '@/utils/haptics';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

export interface ToastOptions {
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
  duration?: number;
}

interface ToastContextValue {
  show: (options: ToastOptions | string) => void;
  success: (message: string, actionLabel?: string, onAction?: () => void) => void;
  info: (message: string, actionLabel?: string, onAction?: () => void) => void;
  warning: (message: string, actionLabel?: string, onAction?: () => void) => void;
  error: (message: string, actionLabel?: string, onAction?: () => void) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

/**
 * Isolated toast banner overlay so showing/hiding a toast or resizing the window
 * (via useResponsive) never re-renders the entire tree of useToast() consumers.
 */
function ToastBannerOverlay({
  currentToast,
  translateY,
  opacity,
  onHide,
}: {
  currentToast: ToastOptions | null;
  translateY: Animated.Value;
  opacity: Animated.Value;
  onHide: () => void;
}) {
  const { colors, isDark } = useTheme();
  const { isDesktop } = useResponsive();
  if (!currentToast) return null;

  const getToneIcon = (tone?: ToastTone): { name: keyof typeof Ionicons.glyphMap; color: string } => {
    switch (tone) {
      case 'success':
        return { name: 'checkmark-circle', color: '#10B981' };
      case 'warning':
        return { name: 'warning', color: '#F59E0B' };
      case 'error':
        return { name: 'alert-circle', color: '#EF4444' };
      case 'info':
      default:
        return { name: 'information-circle', color: colors.brandPrimary };
    }
  };

  return (
    <Animated.View
      style={[
        styles.toastContainer,
        {
          transform: [{ translateY }],
          opacity,
          top: isDesktop ? 24 : 54,
          left: isDesktop ? undefined : 16,
          right: isDesktop ? 32 : 16,
          maxWidth: isDesktop ? 420 : undefined,
          backgroundColor: isDark ? '#1E293B' : '#0F172A',
          borderColor: 'rgba(255, 255, 255, 0.08)',
        },
      ]}
    >
      <View style={styles.toastInner}>
        <Ionicons
          name={getToneIcon(currentToast.tone).name}
          size={20}
          color={getToneIcon(currentToast.tone).color}
          style={{ marginRight: 10 }}
        />
        <AppText
          variant="bodySmall"
          weight="medium"
          style={{ flex: 1, color: '#F8FAFC', fontSize: 13 }}
        >
          {currentToast.message}
        </AppText>
        {currentToast.actionLabel && currentToast.onAction && (
          <Pressable
            onPress={() => {
              currentToast.onAction?.();
              onHide();
            }}
            style={styles.actionBtn}
          >
            <AppText weight="bold" style={{ color: colors.brandPrimary, fontSize: 12 }}>
              {currentToast.actionLabel}
            </AppText>
          </Pressable>
        )}
        <Pressable onPress={onHide} hitSlop={12} style={{ marginLeft: 8 }}>
          <Ionicons name="close" size={16} color="#94A3B8" />
        </Pressable>
      </View>
    </Animated.View>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [currentToast, setCurrentToast] = useState<ToastOptions | null>(null);
  const translateY = useRef(new Animated.Value(-100)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const timeoutRef = useRef<any>(null);

  const hideToast = useCallback(() => {
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: -100,
        duration: 220,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }),
    ]).start(() => {
      setCurrentToast(null);
    });
  }, [translateY, opacity]);

  const show = useCallback((options: ToastOptions | string) => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }

    const toastOpts: ToastOptions = typeof options === 'string' ? { message: options, tone: 'info' } : options;
    setCurrentToast(toastOpts);

    if (toastOpts.tone === 'success') haptics.success();
    else if (toastOpts.tone === 'error') haptics.error();
    else haptics.light();

    Animated.parallel([
      Animated.spring(translateY, {
        toValue: 0,
        damping: 15,
        stiffness: 150,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start();

    timeoutRef.current = setTimeout(() => {
      hideToast();
    }, toastOpts.duration ?? 3500);
  }, [translateY, opacity, hideToast]);

  const success = useCallback((message: string, actionLabel?: string, onAction?: () => void) => {
    show({ message, tone: 'success', actionLabel, onAction });
  }, [show]);

  const info = useCallback((message: string, actionLabel?: string, onAction?: () => void) => {
    show({ message, tone: 'info', actionLabel, onAction });
  }, [show]);

  const warning = useCallback((message: string, actionLabel?: string, onAction?: () => void) => {
    show({ message, tone: 'warning', actionLabel, onAction });
  }, [show]);

  const error = useCallback((message: string, actionLabel?: string, onAction?: () => void) => {
    show({ message, tone: 'error', actionLabel, onAction });
  }, [show]);

  const contextValue = useMemo<ToastContextValue>(
    () => ({ show, success, info, warning, error }),
    [show, success, info, warning, error],
  );

  return (
    <ToastContext.Provider value={contextValue}>
      {children}
      <ToastBannerOverlay
        currentToast={currentToast}
        translateY={translateY}
        opacity={opacity}
        onHide={hideToast}
      />
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider');
  }
  return context;
}

const styles = StyleSheet.create({
  toastContainer: {
    position: 'absolute',
    zIndex: 99999,
    borderRadius: 14,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 3,
    overflow: 'hidden',
  },
  toastInner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  actionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
    borderRadius: 8,
    marginLeft: 10,
  },
});
