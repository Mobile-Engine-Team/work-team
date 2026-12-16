import { useCallback, useEffect, useRef, useState } from "react";

import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { fetchRemainTokenPoint } from "@/react-app/domains/auth/mobilework-client";

type LoadOptions = {
  /** Manual refresh keeps the previous balance visible until the new value arrives. */
  manual?: boolean;
};

/** Fetch usage balance when the account dropdown opens; supports manual refresh. */
export function useAccountUsageBalance(menuOpen: boolean) {
  const [balance, setBalance] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const fetchIdRef = useRef(0);

  const loadBalance = useCallback(async (options?: LoadOptions) => {
    const fetchId = ++fetchIdRef.current;
    setLoading(true);
    if (!options?.manual) {
      setBalance(null);
      setTotal(null);
    }
    try {
      const result = await fetchRemainTokenPoint();
      if (fetchId !== fetchIdRef.current) return;
      if (result.ok) {
        setBalance(result.balance);
        setTotal(result.total);
        return;
      }
      toast.error(t("mw_settings.account.usage_balance_fetch_failed"));
    } catch {
      if (fetchId !== fetchIdRef.current) return;
      toast.error(t("mw_settings.account.usage_balance_fetch_failed"));
    } finally {
      if (fetchId === fetchIdRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    void loadBalance();
    return () => {
      fetchIdRef.current += 1;
    };
  }, [menuOpen, loadBalance]);

  const refetch = useCallback(() => {
    void loadBalance({ manual: true });
  }, [loadBalance]);

  return { balance, total, loading, refetch };
};
