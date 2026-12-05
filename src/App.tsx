import { useState } from "react";
import { AuthView } from "./components/AuthView";
import { MyBookingsView } from "./components/MyBookingsView";
import { WorkshopsView } from "./components/WorkshopsView";
import { useAuth } from "./hooks/useAuth";
import { isSupabaseConfigured } from "./lib/supabase";

type PageTab = "workshops" | "bookings";

export function App() {
  const { user, loading, signIn, signUp, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<PageTab>("workshops");

  if (!isSupabaseConfigured) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 px-4">
        <div className="max-w-md rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold text-zinc-950">ORYN</h1>
          <p className="mt-1 text-xs text-zinc-500">Ideas Into Experiences.</p>
          <p className="mt-4 text-sm text-zinc-700">
            Supabase environment variables are not configured. Set{" "}
            <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs">
              VITE_SUPABASE_URL
            </code>{" "}
            and{" "}
            <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs">
              VITE_SUPABASE_ANON_KEY
            </code>{" "}
            to run the application.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50">
        <div className="text-sm text-zinc-500">Loading ORYN...</div>
      </div>
    );
  }

  if (!user) {
    return <AuthView onSignIn={signIn} onSignUp={signUp} />;
  }

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <header className="sticky top-0 z-10 border-b border-zinc-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-baseline gap-3">
            <span className="text-lg font-semibold tracking-tight text-zinc-950">
              ORYN
            </span>
            <span className="hidden text-xs text-zinc-500 sm:inline">
              Ideas Into Experiences.
            </span>
          </div>

          <nav className="flex items-center gap-1 rounded-xl bg-zinc-100 p-1 text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab("workshops")}
              className={`rounded-lg px-3.5 py-1.5 transition ${
                activeTab === "workshops"
                  ? "bg-white text-zinc-950 shadow-2xs"
                  : "text-zinc-600 hover:text-zinc-950"
              }`}
            >
              Workshops
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("bookings")}
              className={`rounded-lg px-3.5 py-1.5 transition ${
                activeTab === "bookings"
                  ? "bg-white text-zinc-950 shadow-2xs"
                  : "text-zinc-600 hover:text-zinc-950"
              }`}
            >
              My Bookings
            </button>
          </nav>

          <div className="flex items-center gap-3">
            <span className="hidden max-w-44 truncate text-xs text-zinc-500 md:inline">
              {user.email}
            </span>
            <button
              type="button"
              onClick={() => void signOut()}
              className="rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50"
            >
              Log out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        {activeTab === "workshops" ? (
          <WorkshopsView
            onNavigateMyBookings={() => setActiveTab("bookings")}
          />
        ) : (
          <MyBookingsView />
        )}
      </main>
    </div>
  );
}

export default App;
