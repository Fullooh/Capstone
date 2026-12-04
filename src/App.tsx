import { Toaster } from "sonner";
import { SiteHeader } from "@/components/SiteHeader";
import { usePathname } from "@/lib/router";
import { HomePage } from "@/pages/HomePage";
import { LoginPage } from "@/pages/LoginPage";
import { SignupPage } from "@/pages/SignupPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { SchoolPage } from "@/pages/SchoolPage";
import { WorkPage } from "@/pages/WorkPage";
import { NotesPage } from "@/pages/NotesPage";
import { WorkoutPage } from "@/pages/WorkoutPage";
import { PersonalPage } from "@/pages/PersonalPage";
import { GoalsPage } from "@/pages/GoalsPage";
import { SchedulePage } from "@/pages/SchedulePage";
import { NotFoundPage } from "@/pages/NotFoundPage";


function CurrentPage({ pathname }: { pathname: string }) {
  switch (pathname) {
    case "/login":
      return <LoginPage />;
    case "/signup":
      return <SignupPage />;
    case "/dashboard":
      return <DashboardPage />;
    case "/school":
      return <SchoolPage />;
    case "/work":
      return <WorkPage />;
    case "/notes":
      return <NotesPage />;
    case "/workout":
      return <WorkoutPage />;
    case "/personal":
      return <PersonalPage />;
    case "/goals":
      return <GoalsPage />;
    case "/schedule":
      return <SchedulePage />;
    case "/":
      return <HomePage />;
    default:
      return <NotFoundPage />;
  }
}

function App() {
  const pathname = usePathname();

  return (
    <div className="min-h-svh bg-background">
      <SiteHeader />
      <CurrentPage pathname={pathname} />
      <Toaster position="top-center" richColors closeButton />
    </div>
  );
}

export default App;