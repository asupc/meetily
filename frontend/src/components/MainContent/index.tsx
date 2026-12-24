'use client';

import React from 'react';
import { TopRackBar } from './TopRackBar';

interface MainContentProps {
  children: React.ReactNode;
}

const MainContent: React.FC<MainContentProps> = ({ children }) => {
  return (
    <main className="flex-1 min-w-0 h-screen flex flex-col overflow-hidden bg-background">
      <TopRackBar />
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        {children}
      </div>
    </main>
  );
};

export default MainContent;
