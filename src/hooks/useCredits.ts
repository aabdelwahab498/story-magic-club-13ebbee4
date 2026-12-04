import { useQuery } from '@tanstack/react-query';
import { accountApi } from '@/api/account.api';
import { useAuth } from './useAuth';

export function useCredits() {
  const { user } = useAuth();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['user-credits', user?.id],
    queryFn: async () => {
      if (!user) return { balance: 0 };

      return accountApi.getCredits();
    },
    enabled: !!user,
  });

  return {
    balance: data?.balance ?? 0,
    isLoading,
    error,
    refetch
  };
}
