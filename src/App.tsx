import React, { useEffect, useMemo, useState } from 'react';
import { ThemeProvider } from './context/ThemeContext';
import { AdminPanel } from './components/admin/AdminPanel';
import { ForgotPasswordModal } from './components/auth/ForgotPasswordModal';
import { LoginForm } from './components/auth/LoginForm';
import { ResetPasswordForm } from './components/auth/ResetPasswordForm';
import { SignupForm } from './components/auth/SignupForm';
import { PendingApproval } from './components/auth/PendingApproval';
import { ClientGrid } from './components/clients/ClientGrid';
import { ProfileView } from './components/profile/ProfileView';
import { StatPills } from './components/dashboard/StatPills';
import { Header } from './components/layout/Header';
import { NavigationTabs, TabKey } from './components/layout/NavigationTabs';
import { CommentModal } from './components/tasks/CommentModal';
import { TaskFilterBar } from './components/tasks/TaskFilterBar';
import { TaskModal } from './components/tasks/TaskModal';
import { TaskTable } from './components/tasks/TaskTable';
import { Toast } from './components/ui/Toast';
import { AuthProvider, useAuth } from './context/AuthContext';
import { TaskProvider, useTasks } from './context/TaskContext';
import { isNearDeadline, isOverdue } from './lib/dateUtils';
import { canEditTask } from './lib/permissions';
import { Task } from './types';
import { RequestTaskModal } from './components/tasks/RequestTaskModal';
import { TaskRequestsView } from './components/tasks/TaskRequestsView';
import { NotificationsView } from './components/notifications/NotificationsView';
import { NotificationProvider } from './context/NotificationContext';
import { CompletedTasksModal } from './components/tasks/CompletedTasksModal';
import { ManpowerView } from './components/manpower/ManpowerView';
import { MonthlyCostView } from './components/monthlyCost/MonthlyCostView';
import { PublicCostForm } from './components/monthlyCost/PublicCostForm';
import { PublicExamResult } from './components/examResults/PublicExamResult';
import { TenderAgentView } from './components/tenders/TenderAgentView';
import { InvoiceTracker } from './components/invoices/InvoiceTracker';
import { ProposalTracker } from './components/proposals/ProposalTracker';
import { UploadPanel } from './components/proposals/UploadPanel';
import { FirmCosting } from './components/firmCosting/FirmCosting';
import { ExamLeaveTracker } from './components/examLeave/ExamLeaveTracker';

const MainApp: React.FC = () => {
  const { currentUser, isLoading: authLoading, sessionExpired, logout } = useAuth();
  const { myTasks, teamTasks, teamFilters, myStats, teamStats, isLoading: tasksLoading, toast } = useTasks();

  const [activeTab, setActiveTab] = useState<TabKey>('own');
  const [authView, setAuthView] = useState<'login' | 'signup'>('login');
  const [isForgotModalOpen, setIsForgotModalOpen] = useState(false);
  // Password reset links from the reset email land here as ?reset_token=...
  const [resetToken, setResetToken] = useState<string | null>(
    () => new URLSearchParams(window.location.search).get('reset_token')
  );
  const [loginNotice, setLoginNotice] = useState('');
  // short links look like /cost/K7M2QX9P; the older long ones are ?cost_link=...
  const [costLinkToken] = useState<string | null>(() =>
    window.location.pathname.match(/^\/cost\/([A-Za-z0-9-]{4,64})\/?$/)?.[1] ?? new URLSearchParams(window.location.search).get('cost_link'));
  // exam result links for applicants: /result/CODE (no login)
  const [examResultCode] = useState<string | null>(() =>
    window.location.pathname.match(/^\/result\/([A-Za-z0-9-]{4,32})\/?$/)?.[1] ?? null);

  const finishPasswordReset = (message: string) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('reset_token');
    window.history.replaceState(null, '', url.toString());
    setResetToken(null);
    setLoginNotice(message);
    setAuthView('login');
  };

  // Default tab should always be 'own' ("My Tasks") upon login or user change
  useEffect(() => {
    if (currentUser) {
      setActiveTab('own');
    }
  }, [currentUser?.id]);

  // Modal States
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskModalMode, setTaskModalMode] = useState<'own' | 'team'>('own');
  const [commentTask, setCommentTask] = useState<Task | null>(null);
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [isCompletedModalOpen, setIsCompletedModalOpen] = useState(false);
  const [completedModalScope, setCompletedModalScope] = useState<'own' | 'team'>('own');
  // The list opened by clicking a counter (Total, Pending, In Progress, Overdue)
  const [listModal, setListModal] = useState<null | { scope: 'own' | 'team'; kind: 'overdue' | 'pending' | 'inprogress' | 'active' }>(null);

  // Filter active tasks (completed tasks are archived and shown via Completed modal/profile)
  const activeMyTasks = useMemo(
    () => myTasks.filter(t => t.status !== 'Completed'),
    [myTasks]
  );
  const completedMyTasks = useMemo(
    () => myTasks.filter(t => t.status === 'Completed'),
    [myTasks]
  );

  // Team active and completed tasks
  const activeTeamTasks = useMemo(() => {
    let list: typeof teamTasks;
    if (teamFilters.status === 'Completed') {
      list = teamTasks.filter(t => t.status === 'Completed');
    } else if (teamFilters.status && teamFilters.status !== 'All') {
      list = teamTasks.filter(t => t.status === teamFilters.status);
    } else {
      list = teamTasks.filter(t => t.status !== 'Completed');
    }
    const q = (teamFilters.searchTerm || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter(t =>
      [t.particular, t.clientName, t.assignedToName].some(v => (v || '').toLowerCase().includes(q))
    );
  }, [teamTasks, teamFilters.status, teamFilters.searchTerm]);

  // The tasks behind the OVERDUE counter (same rule as the counter itself)
  const listModalTasks = useMemo(() => {
    if (!listModal) return [];
    const source = listModal.scope === 'team' ? teamTasks : myTasks;
    switch (listModal.kind) {
      case 'overdue': return source.filter(t => isOverdue(t.deadline, t.status));
      case 'pending': return source.filter(t => t.status === 'Pending');
      case 'inprogress': return source.filter(t => t.status === 'In Progress');
      default: return source.filter(t => t.status !== 'Completed');
    }
  }, [listModal, myTasks, teamTasks]);

  const completedTeamTasks = useMemo(
    () => teamTasks.filter(t => t.status === 'Completed'),
    [teamTasks]
  );

  // Urgent tasks (near deadline or overdue among active tasks)
  const urgentTasks = useMemo(
    () => activeMyTasks.filter(t => isNearDeadline(t.deadline, t.status) || isOverdue(t.deadline, t.status)),
    [activeMyTasks]
  );

  // Monthly Cost links for staff who left land here as /cost/CODE or ?cost_link=... (no login needed)
  if (costLinkToken) {
    return <PublicCostForm token={costLinkToken} />;
  }
  if (examResultCode) {
    return <PublicExamResult code={examResultCode} />;
  }

  if (authLoading) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ fontSize: '15px', color: 'var(--ink-soft)' }}>Loading ACNABIN Portal…</div>
      </div>
    );
  }

  if (resetToken) {
    return <ResetPasswordForm token={resetToken} onDone={finishPasswordReset} />;
  }

  // If user is not logged in, show Auth screens
  if (!currentUser) {
    return (
      <>
        {authView === 'login' ? (
          <LoginForm
            onSwitchToSignup={() => setAuthView('signup')}
            onSwitchToForgot={() => setIsForgotModalOpen(true)}
            notice={loginNotice}
          />
        ) : (
          <SignupForm onSwitchToLogin={() => setAuthView('login')} />
        )}

        <ForgotPasswordModal
          isOpen={isForgotModalOpen}
          onClose={() => setIsForgotModalOpen(false)}
        />
        <Toast message={toast} />
      </>
    );
  }

  // Not active (senior signup waiting for Admin approval, or deactivated): no access to the app
  if (currentUser.status !== 'ACTIVE') {
    return <PendingApproval user={currentUser} onLogout={logout} />;
  }

  // Open Add Task Modal
  const handleOpenAddTask = (mode: 'own' | 'team' = 'own') => {
    setEditingTask(null);
    setTaskModalMode(mode);
    setIsTaskModalOpen(true);
  };

  const handleEditTask = (task: Task) => {
    if (!canEditTask(currentUser, task, activeTab === 'team')) {
      setCommentTask(task);
      return;
    }
    setEditingTask(task);
    setTaskModalMode(activeTab === 'team' ? 'team' : 'own');
    setIsTaskModalOpen(true);
  };

  const handleOpenComment = (task: Task) => {
    setCommentTask(task);
  };

  return (
    <div className="app-container">
      {sessionExpired && (
        <div
          role="alert"
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap',
            background: '#FEF3C7', color: '#92400E', border: '1px solid #FCD34D', borderRadius: '8px',
            padding: '10px 14px', margin: '8px 0', fontSize: '13px', fontWeight: 600
          }}
        >
          <span>Your login on this device has expired, so some details (profile, exam leave, salary info) may show blank. Please log out and log in again.</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void logout()}>Log out now</button>
        </div>
      )}
      {/* Header & User Profile Bar */}
      <Header 
        onOpenAddTask={() => handleOpenAddTask('own')} 
        onOpenRequestTask={() => setIsRequestModalOpen(true)}
        onOpenNotifications={() => setActiveTab('notifications')}
      />

      {/* Navigation Tabs */}
      <NavigationTabs activeTab={activeTab} onSelectTab={setActiveTab} />

      {/* Pane 1: My Tasks */}
      {activeTab === 'own' && (
        <div className="tab-pane">
          <StatPills
            stats={myStats}
            variant="maroon"
            onPillClick={pill => {
              if (pill === 'COMPLETED') {
                setCompletedModalScope('own');
                setIsCompletedModalOpen(true);
              } else if (pill === 'OVERDUE') {
                setListModal({ scope: 'own', kind: 'overdue' });
              } else if (pill === 'PENDING') {
                setListModal({ scope: 'own', kind: 'pending' });
              } else if (pill === 'IN PROGRESS') {
                setListModal({ scope: 'own', kind: 'inprogress' });
              } else if (pill === 'TOTAL') {
                setListModal({ scope: 'own', kind: 'active' });
              }
            }}
          />

          {/* Primary Active Task Table */}
          <TaskTable
            title="MY TASKS"
            bannerColor="teal"
            tasks={activeMyTasks}
            isLoading={tasksLoading}
            emptyMessage="You have no active tasks at the moment."
            onEditTask={handleEditTask}
            onOpenComment={handleOpenComment}
          />

          {/* Near Deadline / Overdue Urgent Tasks Table */}
          {urgentTasks.length > 0 && (
            <TaskTable
              title="⚠️ NEAR DEADLINE & OVERDUE TASKS"
              bannerColor="maroon"
              tasks={urgentTasks}
              isLoading={tasksLoading}
              emptyMessage="No urgent tasks."
              onEditTask={handleEditTask}
              onOpenComment={handleOpenComment}
            />
          )}
        </div>
      )}

      {/* Pane 2: Team Tasks */}
      {activeTab === 'team' && (
        <div className="tab-pane">
          <StatPills
            stats={teamStats}
            variant="teal"
            onPillClick={pill => {
              if (pill === 'COMPLETED') {
                setCompletedModalScope('team');
                setIsCompletedModalOpen(true);
              } else if (pill === 'OVERDUE') {
                setListModal({ scope: 'team', kind: 'overdue' });
              } else if (pill === 'PENDING') {
                setListModal({ scope: 'team', kind: 'pending' });
              } else if (pill === 'IN PROGRESS') {
                setListModal({ scope: 'team', kind: 'inprogress' });
              } else if (pill === 'TOTAL') {
                setListModal({ scope: 'team', kind: 'active' });
              }
            }}
          />
          <TaskFilterBar onOpenAssignModal={() => handleOpenAddTask('team')} shownCount={activeTeamTasks.length} />
          <TaskTable
            title="TEAM ENGAGEMENT TASKS"
            bannerColor="maroon"
            tasks={activeTeamTasks}
            showTeamColumns={true}
            isLoading={tasksLoading}
            emptyMessage={
              teamFilters.status === 'Completed'
                ? 'No completed team tasks match the current filters.'
                : 'No active team tasks match the current filters.'
            }
            onEditTask={handleEditTask}
            onOpenComment={handleOpenComment}
          />
        </div>
      )}

      {/* Pane 3: Task Requests */}
      {activeTab === 'requests' && (
        <div className="tab-pane">
          <TaskRequestsView />
        </div>
      )}

      {/* Pane 4: Notifications Tab */}
      {activeTab === 'notifications' && (
        <div className="tab-pane">
          <NotificationsView />
        </div>
      )}

      {/* Pane 5: My Profile (including Assigned Clients) */}
      {activeTab === 'profile' && (
        <div className="tab-pane">
          <ProfileView onNavigateToTasks={() => setActiveTab('own')} />
        </div>
      )}

      {/* Pane 6: Manpower Directory */}
      {activeTab === 'manpower' && (
        <ManpowerView />
      )}

      {activeTab === 'monthly-cost' && <MonthlyCostView />}

      {activeTab === 'firm-costing' && <FirmCosting />}

      {/* Central Exam Leave Management */}
      {activeTab === 'exam-leave' && <ExamLeaveTracker />}

      {/* Proposal Tracker (people the Admin chose) */}
      {activeTab === 'invoices' && <InvoiceTracker />}

      {activeTab === 'proposals' && <ProposalTracker />}

      {activeTab === 'tenders' && <TenderAgentView />}

      {/* Pane 7: Admin Panel */}
      {activeTab === 'admin' && (
        <div className="tab-pane">
          <AdminPanel />
        </div>
      )}

      {/* Background attachment uploads (Proposal Tracker) */}
      <UploadPanel />

      {/* Modals */}
      <TaskModal
        isOpen={isTaskModalOpen}
        onClose={() => setIsTaskModalOpen(false)}
        taskToEdit={editingTask}
        mode={taskModalMode}
      />

      <RequestTaskModal
        isOpen={isRequestModalOpen}
        onClose={() => setIsRequestModalOpen(false)}
      />

      <CommentModal
        isOpen={Boolean(commentTask)}
        onClose={() => setCommentTask(null)}
        task={commentTask}
      />

      <CompletedTasksModal
        isOpen={isCompletedModalOpen}
        onClose={() => setIsCompletedModalOpen(false)}
        tasks={completedModalScope === 'team' ? completedTeamTasks : completedMyTasks}
        title={completedModalScope === 'team' ? 'Completed Team Tasks Archive' : 'My Completed Tasks Archive'}
        showTeamColumns={completedModalScope === 'team'}
        onEditTask={handleEditTask}
        onOpenComment={handleOpenComment}
      />

      <CompletedTasksModal
        isOpen={listModal !== null}
        onClose={() => setListModal(null)}
        tasks={listModalTasks}
        title={`${listModal?.scope === 'team' ? 'Team' : 'My'} ${{ overdue: 'Overdue Tasks', pending: 'Pending Tasks', inprogress: 'In-Progress Tasks', active: 'Active Tasks' }[listModal?.kind || 'active']}`}
        variant={listModal?.kind || 'active'}
        showTeamColumns={listModal?.scope === 'team'}
        onEditTask={handleEditTask}
        onOpenComment={handleOpenComment}
      />

      <Toast message={toast} />
    </div>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <TaskProvider>
          <NotificationProvider>
            <MainApp />
          </NotificationProvider>
        </TaskProvider>
      </ThemeProvider>
    </AuthProvider>
  );
}

