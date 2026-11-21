/* Global client state: session, navigation view, dialogs, cart */
import { create } from "zustand";
import type { CartItem, CheckoutResult, SafeUser } from "@/lib/types";

export type View = "home" | "dashboard" | "admin";
export type AuthMode = "signin" | "signup";
export type CheckoutStep = "cart" | "payment" | "success";

interface AppState {
  user: SafeUser | null;
  authLoading: boolean;

  view: View;
  authOpen: boolean;
  authMode: AuthMode;
  checkoutOpen: boolean;
  checkoutStep: CheckoutStep;
  lastOrder: CheckoutResult | null;
  pendingScroll: string | null;

  cart: CartItem[];

  setUser: (u: SafeUser | null) => void;
  setAuthLoading: (b: boolean) => void;
  setView: (v: View) => void;
  openAuth: (mode?: AuthMode) => void;
  closeAuth: () => void;
  setAuthMode: (m: AuthMode) => void;
  openCheckout: () => void;
  closeCheckout: () => void;
  setCheckoutStep: (s: CheckoutStep) => void;
  setLastOrder: (r: CheckoutResult | null) => void;
  scrollTo: (id: string) => void;
  clearPendingScroll: () => void;

  addToCart: (item: CartItem) => void;
  removeFromCart: (key: string) => void;
  clearCart: () => void;
}

export const useApp = create<AppState>((set) => ({
  user: null,
  authLoading: true,

  view: "home",
  authOpen: false,
  authMode: "signin",
  checkoutOpen: false,
  checkoutStep: "cart",
  lastOrder: null,
  pendingScroll: null,

  cart: [],

  setUser: (u) => set({ user: u }),
  setAuthLoading: (b) => set({ authLoading: b }),
  setView: (v) => {
    if (typeof window !== "undefined") {
      const path = v === "home" ? "/" : v === "admin" ? "/admin" : "/dashboard";
      if (window.location.pathname !== path) window.history.pushState({}, "", path);
    }
    set({ view: v, pendingScroll: null });
  },
  openAuth: (mode) => set({ authOpen: true, authMode: mode ?? "signin" }),
  closeAuth: () => set({ authOpen: false }),
  setAuthMode: (m) => set({ authMode: m }),
  openCheckout: () => set({ checkoutOpen: true, checkoutStep: "cart" }),
  closeCheckout: () => set({ checkoutOpen: false }),
  setCheckoutStep: (s) => set({ checkoutStep: s }),
  setLastOrder: (r) => set({ lastOrder: r }),
  scrollTo: (id) => set({ pendingScroll: id }),
  clearPendingScroll: () => set({ pendingScroll: null }),

  addToCart: (item) =>
    set((s) => {
      const existing = s.cart.find((c) => c.key === item.key);
      if (existing) return { cart: s.cart.map((c) => (c.key === item.key ? item : c)) };
      return { cart: [...s.cart, item] };
    }),
  removeFromCart: (key) => set((s) => ({ cart: s.cart.filter((c) => c.key !== key) })),
  clearCart: () => set({ cart: [] }),
}));
