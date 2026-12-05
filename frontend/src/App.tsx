import React from 'react';
import { AppShell } from './components/AppShell';
import { DashboardTab } from './features/dashboard/DashboardTab';
import { ExamWorkspace } from './features/exam/ExamWorkspace';
import { ResumeHub } from './features/resume/ResumeHub';
import { ActiveRecallStudio } from './features/studio/ActiveRecallStudio';
import { TextbookViewer } from './features/textbook/TextbookViewer';
import { FaceToFaceTutor } from './features/tutor/FaceToFaceTutor';
import { useAppStore } from './store/useAppStore';

export const App: React.FC = () => {
  const activeTab = useAppStore((s) => s.activeTab);

  const renderPage = () => {
    switch (activeTab) {
      case 'tutor':
        return <FaceToFaceTutor />;
      case 'resume':
        return <ResumeHub />;
      case 'textbook':
        return <TextbookViewer />;
      case 'exam':
        return <ExamWorkspace />;
      case 'studio':
        return <ActiveRecallStudio />;
      case 'dashboard':
        return <DashboardTab />;
      default:
        return <FaceToFaceTutor />;
    }
  };

  return <AppShell>{renderPage()}</AppShell>;
};

export default App;
