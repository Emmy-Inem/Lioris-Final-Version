import { useMemo } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { useViewScope } from '@/hooks/useViewScope';
import { UserProfile } from '@/api/types';

/**
 * Single source of truth for resolving the viewer's active campus code across Student, Alumni, Staff,
 * and Admin views — replaces scattered `effectiveCampus` ternaries that drifted between `'GLOBAL'` and `''`.
 */
export function useEffectiveCampus(profile?: Pick<UserProfile, 'institutionCode'> | null): {
  effectiveCampus: string;
  isGlobal: boolean;
  campusFilter: string | undefined;
} {
  const { user } = useAuth();
  const { activeCampusCode } = useViewScope();

  return useMemo(() => {
    const raw = (activeCampusCode || profile?.institutionCode || user?.campusCode || 'GLOBAL').trim().toUpperCase();
    const effectiveCampus = raw || 'GLOBAL';
    const isGlobal = effectiveCampus === 'GLOBAL' || effectiveCampus === 'ALL';
    return {
      effectiveCampus,
      isGlobal,
      campusFilter: isGlobal ? undefined : effectiveCampus,
    };
  }, [activeCampusCode, profile?.institutionCode, user?.campusCode]);
}
