import React from 'react';
import { useExamStore } from '../../store/useExamStore';
import { ExamGenerator } from './ExamGenerator';
import { ExamRunner } from './ExamRunner';

export const ExamWorkspace: React.FC = () => {
  const currentExam = useExamStore((s) => s.currentExam);
  return currentExam ? <ExamRunner /> : <ExamGenerator />;
};
