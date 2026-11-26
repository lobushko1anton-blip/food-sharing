import { DEMO_USERS } from '../data/mockUsers';
import { AuthResult, ProfileInput, RegisterPayload, StoredUser, User } from '../types/user';
import { getProfileErrors, isProfileLocation, profileName } from '../utils/profile';
import { storageService } from './storageService';

const AUTH_STORAGE_KEY = 'food_sharing_current_user';
export const PROFILE_OVERRIDES_KEY = 'food_sharing_profile_overrides_v1';
const REGISTERED_USERS_KEY = 'food_sharing_registered_users_v1';
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;

const isValidStoredUser = (item: unknown): item is StoredUser => {
  if (!item || typeof item !== 'object') return false;
  const u = item as Record<string, unknown>;
  return (
    typeof u.id === 'string' &&
    typeof u.name === 'string' &&
    typeof u.email === 'string' &&
    typeof u.password === 'string' &&
    (u.role === 'buyer' || u.role === 'cook' || u.role === 'moderator')
  );
};

const getRegisteredUsers = (): StoredUser[] => {
  const raw = storageService.get<unknown>(REGISTERED_USERS_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidStoredUser);
};

const toPublicUser = (source: StoredUser): User => ({
  id: source.id,
  name: source.name,
  email: source.email,
  role: source.role,
  avatarUrl: source.avatarUrl,
  district: source.district,
});

type ProfileOverride = Partial<Pick<User, 'name' | 'firstName' | 'lastName' | 'district' | 'bio' | 'profileLocation'>>;

function readProfileOverrides(): Record<string, ProfileOverride | undefined> {
  const saved = storageService.get<unknown>(PROFILE_OVERRIDES_KEY, {});
  return saved && typeof saved === 'object' && !Array.isArray(saved)
    ? saved as Record<string, ProfileOverride> : {};
}

function withProfile(user: User): User {
  const profile = readProfileOverrides()[user.id];
  if (!profile) return user;
  return {
    ...user,
    name: typeof profile.name === 'string' && profile.name.trim() ? profile.name : user.name,
    firstName: typeof profile.firstName === 'string' ? profile.firstName : user.firstName,
    lastName: typeof profile.lastName === 'string' ? profile.lastName : user.lastName,
    district: typeof profile.district === 'string' ? profile.district : user.district,
    bio: typeof profile.bio === 'string' ? profile.bio : user.bio,
    profileLocation: profile.profileLocation === null || isProfileLocation(profile.profileLocation)
      ? profile.profileLocation : user.profileLocation,
  };
}

export const authService = {
  updateProfile(user: User, input: ProfileInput): User | null {
    if (Object.values(getProfileErrors(input)).some(Boolean)) return null;
    const firstName = input.firstName.trim(), lastName = input.lastName.trim();
    const current = profileName(user);
    const name = firstName === current.firstName && lastName === current.lastName
      ? user.name : [firstName, lastName].filter(Boolean).join(' ');
    const updated = { name, firstName, lastName, bio: input.bio, profileLocation: input.profileLocation, district: user.district };
    const profiles = readProfileOverrides();
    if (!storageService.set(PROFILE_OVERRIDES_KEY, { ...profiles, [user.id]: { ...profiles[user.id], ...updated } })) return null;
    return { ...user, ...updated };
  },

  getPublicDisplayNames(): ReadonlyMap<string, string> {
    const names = new Map<string, string>();
    for (const [id, profile] of Object.entries(readProfileOverrides())) {
      if (typeof profile?.name === 'string' && profile.name.trim()) names.set(id, profile.name);
    }
    return names;
  },

  getCurrentUser(): User | null {
    const raw = storageService.get<unknown>(AUTH_STORAGE_KEY, null);
    if (!raw || typeof raw !== 'object') return null;
    const u = raw as Record<string, unknown>;
    if (
      typeof u.id === 'string' &&
      typeof u.name === 'string' &&
      typeof u.email === 'string' &&
      (u.role === 'buyer' || u.role === 'cook' || u.role === 'moderator')
    ) {
      return withProfile(raw as User);
    }
    return null;
  },

  login(email: string, password: string): User | null {
    const normalizedEmail = email.trim().toLowerCase();
    const allUsers: StoredUser[] = [...DEMO_USERS, ...getRegisteredUsers()];
    const found = allUsers.find(
      (u) => u.email.toLowerCase() === normalizedEmail && u.password === password
    );
    if (!found) return null;

    const user = toPublicUser(found);
    storageService.set(AUTH_STORAGE_KEY, user);
    return withProfile(user);
  },

  register(payload: RegisterPayload): AuthResult {
    const name = payload.name.trim();
    const email = payload.email.trim().toLowerCase();
    const { password, confirmPassword, role } = payload;

    if (!name || !email || !password || !confirmPassword) {
      return { ok: false, error: 'Будь ласка, заповніть усі обов’язкові поля.' };
    }

    if (role !== 'buyer' && role !== 'cook') {
      return { ok: false, error: 'Неприпустима роль для самостійної реєстрації.' };
    }

    if (!EMAIL_REGEX.test(email)) {
      return { ok: false, error: 'Введіть коректну адресу електронної пошти.' };
    }

    if (password.length < MIN_PASSWORD_LENGTH) {
      return {
        ok: false,
        error: `Пароль має містити щонайменше ${MIN_PASSWORD_LENGTH} символів.`,
      };
    }

    if (password !== confirmPassword) {
      return { ok: false, error: 'Паролі не збігаються.' };
    }

    const registeredUsers = getRegisteredUsers();
    const emailExists = [...DEMO_USERS, ...registeredUsers].some(
      (u) => u.email.toLowerCase() === email
    );

    if (emailExists) {
      return {
        ok: false,
        error: 'Користувач із такою електронною поштою вже існує.',
      };
    }

    const newStoredUser: StoredUser = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      email,
      password,
      role,
      district: 'Центр',
    };

    const saved = storageService.set(REGISTERED_USERS_KEY, [...registeredUsers, newStoredUser]);
    if (!saved) {
      return { ok: false, error: 'Не вдалося зберегти обліковий запис.' };
    }

    const publicUser = toPublicUser(newStoredUser);
    storageService.set(AUTH_STORAGE_KEY, publicUser);
    return { ok: true, user: publicUser };
  },

  logout(): void {
    storageService.remove(AUTH_STORAGE_KEY);
  },
};
