import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/useAuth';
import { createCheckout } from '@/api/billing.api';

export function useUpgrade() {
  const { session } = useAuth();
  const [isUpgrading, setIsUpgrading] = useState(false);

  const startUpgrade = async (planId: string) => {
    if (!session?.access_token) {
      toast.error('You must be logged in to upgrade');
      return;
    }

    try {
      setIsUpgrading(true);
      const data = await createCheckout(planId);
      if (data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
      } else {
        throw new Error('Invalid checkout response');
      }
    } catch (error: any) {
      toast.error(error.message || 'An error occurred while upgrading');
    } finally {
      setIsUpgrading(false);
    }
  };

  return { startUpgrade, isUpgrading };
}
