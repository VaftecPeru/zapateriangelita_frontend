import React, { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { authService } from '../services/authService';
import apiClient from '../services/apiClient';

interface User {
    id: number;
    name: string;
    email: string;
    role?: string;
    must_change_password?: boolean;
    temporary_password_set_at?: string | null;
    phone?: string;
    google_email?: string | null;
    google_linked_at?: string | null;
}

interface AuthContextType {
    user: User | null;
    loading: boolean;
    sessionError: string | null;
    retrySession: () => Promise<void>;
    favorites: any[];
    login: (userData: User, token: string) => void;
    logout: () => Promise<void>;
    updateUser: (userData: Partial<User>) => void;
    toggleFavorite: (product: any) => Promise<void>;
    favoritesBusy: boolean;
    favoriteError: string | null;
    retryFavorites: () => void;
    isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [favorites, setFavorites] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    const [sessionError, setSessionError] = useState<string | null>(null);
    const sessionVersion = useRef(0);
    const [favoritesBusy, setFavoritesBusy] = useState(false);
    const [favoriteError, setFavoriteError] = useState<string | null>(null);
    const [favoriteReload, setFavoriteReload] = useState(0);
    const favoriteScope = useRef<{ version: number; token: string; ready: boolean; busy: boolean } | null>(null);
    const favoriteToken = user ? localStorage.getItem('token') : null;

    const retryFavorites = () => setFavoriteReload(value => value + 1);

    // MySQL is the source of truth; never share a browser-wide list between accounts.
    useEffect(() => {
        favoriteScope.current = null;
        setFavorites([]);
        setFavoriteError(null);
        setFavoritesBusy(false);
        if (!user?.id || !favoriteToken || loading) return;
        const scope = { version: sessionVersion.current, token: favoriteToken, ready: false, busy: true };
        favoriteScope.current = scope;
        const current = () => favoriteScope.current === scope &&
            sessionVersion.current === scope.version && localStorage.getItem('token') === scope.token;
        setFavoritesBusy(true);
        void apiClient.get('/favorites').then(({ data }) => {
            if (!current()) return;
            if (!Array.isArray(data)) throw new Error('Invalid favorites response');
            setFavorites(data.filter(row => row?.product?.id != null).map(row => row.product));
            scope.ready = true;
        }).catch(() => {
            if (current()) setFavoriteError('No pudimos cargar tus favoritos. Reintenta.');
        }).finally(() => {
            if (current()) { scope.busy = false; setFavoritesBusy(false); }
        });
        return () => { if (favoriteScope.current === scope) favoriteScope.current = null; };
    }, [user?.id, favoriteToken, loading, favoriteReload]);

    const restoreSession = useCallback(async () => {
        const version = ++sessionVersion.current;
        const token = localStorage.getItem('token');
        const isCurrent = () => version === sessionVersion.current && localStorage.getItem('token') === token;
        setLoading(true);
        setSessionError(null);

        if (!token) {
            localStorage.removeItem('user');
            setUser(null);
            setLoading(false);
            return;
        }

        try {
            const response = await authService.getProfile();
            if (!isCurrent()) return;
            const profile = response.data?.user ?? response.data;
            if (!profile?.id || !profile?.email) throw new Error('Perfil de usuario inválido');
            localStorage.setItem('user', JSON.stringify(profile));
            setUser(profile as User);
        } catch (error: any) {
            if (!isCurrent()) return;
            setUser(null);
            if (error.response?.status === 401) {
                // Solo una sesión rechazada por el servidor debe eliminarse.
                localStorage.removeItem('token');
                localStorage.removeItem('user');
            } else {
                // No habilitar rutas privadas con datos locales sin verificar.
                setSessionError('No pudimos verificar tu sesión. Tu acceso está guardado; vuelve a intentar.');
            }
        } finally {
            if (version === sessionVersion.current) setLoading(false);
        }
    }, []);

    useEffect(() => {
        // Legacy global favorites are not imported into any account.
        localStorage.removeItem('favorites');
        void restoreSession();
        return () => { sessionVersion.current += 1; };
    }, [restoreSession]);

    const login = (userData: User, token: string) => {
        if (!userData?.id || !userData?.email || !token?.trim()) {
            throw new Error('El servidor no devolvió una sesión válida.');
        }
        sessionVersion.current += 1;
        favoriteScope.current = null;
        setFavorites([]);
        setFavoriteError(null);
        setFavoriteReload(value => value + 1);
        setSessionError(null);
        setLoading(false);
        localStorage.setItem('user', JSON.stringify(userData));
        localStorage.setItem('token', token);
        setUser(userData);
    };

    const logout = async () => {
        const version = ++sessionVersion.current;
        try {
            if (localStorage.getItem('token')) await authService.logout();
        } catch (error) {
            console.warn('No fue posible revocar la sesión remota.', error);
        } finally {
            if (version === sessionVersion.current) {
                localStorage.removeItem('user');
                localStorage.removeItem('token');
                localStorage.removeItem('favorites');
                setUser(null);
                favoriteScope.current = null;
                setFavorites([]);
                setFavoriteError(null);
                setFavoritesBusy(false);
                setSessionError(null);
                setLoading(false);
            }
        }
    };

    const updateUser = (updatedData: Partial<User>) => {
        setUser(prev => {
            if (!prev) return prev;
            const newUser = { ...prev, ...updatedData };
            localStorage.setItem('user', JSON.stringify(newUser));
            return newUser;
        });
    };

    const toggleFavorite = async (product: any) => {
        const scope = favoriteScope.current;
        const id = Number(product?.id);
        if (!scope || !scope.ready || scope.busy || !Number.isSafeInteger(id) || id <= 0) return;
        const current = () => favoriteScope.current === scope &&
            sessionVersion.current === scope.version && localStorage.getItem('token') === scope.token;
        if (!current()) return;
        scope.busy = true;
        setFavoritesBusy(true);
        setFavoriteError(null);
        try {
            const { data } = await apiClient.post('/favorites', { product_id: id });
            if (!current()) return;
            if (typeof data?.active !== 'boolean') throw new Error('Invalid favorites response');
            setFavorites(prev => data.active
                ? [...prev.filter(item => Number(item.id) !== id), product]
                : prev.filter(item => Number(item.id) !== id));
        } catch {
            if (current()) {
                // The request may have reached the server: reload before allowing another toggle.
                scope.ready = false;
                setFavoriteError('No pudimos confirmar el cambio. Recarga tus favoritos antes de reintentar.');
            }
        } finally {
            if (current()) { scope.busy = false; setFavoritesBusy(false); }
        }
    };

    return (
        <AuthContext.Provider value={{ user, loading, sessionError, retrySession: restoreSession, favorites, login, logout, updateUser, toggleFavorite, favoritesBusy, favoriteError, retryFavorites, isAuthenticated: !!user }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};

