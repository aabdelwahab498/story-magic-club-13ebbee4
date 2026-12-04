import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { accountApi } from '@/api/account.api';
import { useRef } from 'react';

export function useUpgrade() {
  const { session } = useAuth();
  const [isUpgrading, setIsUpgrading] = useState(false);
  const pending = useRef(false);

  const startUpgrade = async (planId: string) => {
    if (!session?.access_token) {
      toast.error('You must be logged in to upgrade');
      return;
    }

    if (pending.current) return;

    try {
      pending.current = true;
      setIsUpgrading(true);
      const data = await accountApi.createCheckout(planId);
      
      if (data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
      } else {
        throw new Error('Invalid checkout response');
      }
    } catch (error: any) {
      toast.error(error.message || 'An error occurred while upgrading');
    } finally {
      pending.current = false;
      setIsUpgrading(false);
    }
  };

  return { startUpgrade, isUpgrading };
}
