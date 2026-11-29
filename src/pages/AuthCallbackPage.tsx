import { Navigate, useLocation } from 'react-router-dom';

export function AuthCallbackPage() {
  const { search, hash } = useLocation();
  const hasError = [search, hash.slice(1)].some(part => {
    const params = new URLSearchParams(part);
    return ['error', 'error_code', 'error_description'].some(key => params.has(key));
  });

  // Leave the callback URL immediately. Only the confirmation outcome goes into navigation state.
  return <Navigate to="/login" replace state={{ emailConfirmation: hasError ? 'failed' : 'sign_in' }} />;
}
