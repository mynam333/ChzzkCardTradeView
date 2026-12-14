import type { Metadata } from 'next';
import { MainLayout } from '../MainLayout';
import { ContestTab } from '../ContestTab';

export const metadata: Metadata = { title: '스티커 공모전' };

export default function ContestsPage() {
  return <MainLayout><ContestTab /></MainLayout>;
}
