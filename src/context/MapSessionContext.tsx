import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { emptyFilters } from '../components/catalog/DishFilters';
import type { ProfileLocation } from '../types/user';
import { defaultMapCamera, readMapSession, saveMapSession, type Camera, type MapSession } from '../utils/mapSession';
import { isProfileLocation } from '../utils/profile';
import { useAuth } from './AuthContext';

type SessionState = [MapSession, Dispatch<SetStateAction<MapSession>>];
const MapSessionContext = createContext<SessionState | null>(null);

export function MapSessionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = isProfileLocation(user?.profileLocation) ? user.profileLocation : null;
  return <AccountMapSession key={user?.id ?? ''} persistence={{ userId: user?.id }} profileLocation={location}>{children}</AccountMapSession>;
}

export function SupabaseMapSessionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = isProfileLocation(user?.profileLocation) ? user.profileLocation : null;
  return <AccountMapSession key={user?.id ?? ''} profileLocation={location}>{children}</AccountMapSession>;
}

function profileCamera(location: ProfileLocation | null): Camera {
  return location ? { center: [location.latitude, location.longitude], zoom: 15 } : defaultMapCamera;
}

function AccountMapSession({ persistence, profileLocation, children }: {
  persistence?: { userId?: string }; profileLocation: ProfileLocation | null; children: ReactNode;
}) {
  const [session, setSession] = useState<MapSession>(() => (persistence && readMapSession(persistence.userId)) ?? {
    userLocation: null, camera: profileCamera(profileLocation), filters: emptyFilters, radius: null, sortOverride: null,
  });
  const previousLocation = useRef(profileLocation);
  useEffect(() => {
    const previous = previousLocation.current;
    previousLocation.current = profileLocation;
    if (previous?.latitude === profileLocation?.latitude && previous?.longitude === profileLocation?.longitude) return;
    setSession(current => current.userLocation ? current : { ...current, camera: profileCamera(profileLocation) });
  }, [profileLocation]);
  const userId = persistence?.userId;
  const shouldPersist = persistence !== undefined;
  useEffect(() => {
    if (shouldPersist) saveMapSession(session, userId);
  }, [session, userId, shouldPersist]);
  return <MapSessionContext.Provider value={[
    { ...session, userLocation: session.userLocation ?? profileLocation }, setSession,
  ]}>{children}</MapSessionContext.Provider>;
}

export function useMapSession(): SessionState {
  const value = useContext(MapSessionContext);
  if (!value) throw new Error('MapSessionProvider is required');
  return value;
}
