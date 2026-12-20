import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { toast } from 'react-hot-toast';
import BrandLogo from '../../components/brand/BrandLogo';
import PageLoader from '../../components/ui/PageLoader';
import { FormBanner } from '../../components/ui/FormBanner';
import { useAuth } from '../../hooks/useAuth';
import { homePathFor } from '../../lib/routeAccess';
import api, { apiFormError } from '../../lib/api';

/** WhatsApp View Order → redeem signed token → vendor portal (no password). */
export default function VendorLinkPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { login } = useAuth();
  const [error, setError] = useState('');
  const token = String(params.get('t') || '').trim();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!token) {
        setError('This vendor link is missing or incomplete.');
        return;
      }
      try {
        const { data } = await api.post('/auth/vendor-link', { token });
        if (cancelled) return;
        login(data.data.accessToken, data.data.user);
        toast.success(`Signed in as ${data.data.user.name}`);
        const dest = data.data.redirectTo
          || homePathFor(data.data.user.role, data.data.user.permissions);
        navigate(dest, { replace: true });
      } catch (err) {
        if (cancelled) return;
        const parsed = apiFormError(err, 'This vendor link is invalid or has expired.');
        setError(parsed.message);
      }
    })();
    return () => { cancelled = true; };
  }, [token, login, navigate]);

  if (error) {
    return (
      <div className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-5 py-10">
        <BrandLogo className="mx-auto h-10" />
        <FormBanner tone="error">{error}</FormBanner>
        <p className="text-center text-sm text-slate-600">
          <Link to="/auth/login" className="font-semibold text-emerald-700 hover:underline">
            Sign in with email
          </Link>
        </p>
      </div>
    );
  }

  return <PageLoader fullscreen label="Opening your vendor portal…" />;
}
