import React from 'react';
import { ProgressDashboard } from './ProgressDashboard';
import { MistakeBank } from './MistakeBank';

export const DashboardTab: React.FC = () => {
  return (
    <div className="h-full overflow-y-auto p-4 lg:p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <ProgressDashboard />
        <MistakeBank />
      </div>
    </div>
  );
};
