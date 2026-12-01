use serde::{Deserialize, Serialize};

pub(crate) use crate::java_library::PsLibraryMetadata;

/// Public Java members returned for a bounded batch of requested types.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JavaTypeMembersMetadata {
    pub(crate) fingerprint: String,
    pub(crate) types: Vec<JavaTypeMembers>,
}

/// Public members discovered for one requested type.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JavaTypeMembers {
    pub(crate) type_name: String,
    pub(crate) available: bool,
    pub(crate) methods: Vec<JavaMethodMember>,
    pub(crate) fields: Vec<JavaFieldMember>,
}

/// One public method, including whether it is static.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JavaMethodMember {
    pub(crate) name: String,
    pub(crate) return_type: String,
    pub(crate) parameters: Vec<JavaMemberParameter>,
    pub(crate) is_static: bool,
}

/// One method parameter.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JavaMemberParameter {
    pub(crate) name: Option<String>,
    pub(crate) type_name: String,
}

/// One public field, including whether it is static.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JavaFieldMember {
    pub(crate) name: String,
    pub(crate) type_name: String,
    pub(crate) is_static: bool,
}

/// The result of checking that a directory is the expected ps repository.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectValidation {
    pub valid: bool,
    pub project_root: String,
    pub missing_paths: Vec<String>,
    pub errors: Vec<String>,
    pub message: Option<String>,
}

/// Problem metadata returned by one of LeetCode's problem queries.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyProblem {
    pub date: String,
    pub frontend_id: String,
    pub title: String,
    pub difficulty: String,
    pub title_slug: String,
    pub url: String,
    pub java_snippet: Option<String>,
    pub content: Option<String>,
    pub stats: Option<ProblemStats>,
}

/// Submission totals ready to display, e.g. "50,925", "153.3K", and "33.2%".
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemStats {
    pub total_accepted: String,
    pub total_submission: String,
    pub ac_rate: String,
}

/// A source file path relative to the selected repository root.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemFileList {
    pub files: Vec<String>,
}

/// A matching line in a repository text file. Line and column are one-based;
/// column counts UTF-16 code units to match editor coordinates.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchMatch {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub preview: String,
}

/// Results from one on-demand project search.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchResult {
    pub matches: Vec<ProjectSearchMatch>,
    pub truncated: bool,
    pub skipped_files: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemFileArgs {
    pub project_root: String,
    pub relative_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameProblemFileArgs {
    pub project_root: String,
    pub relative_path: String,
    pub new_relative_path: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProblemFileArgs {
    pub project_root: String,
    pub relative_path: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemFileContent {
    pub relative_path: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunProblemTestArgs {
    pub project_root: String,
    pub fully_qualified_class_name: String,
    #[serde(default)]
    pub test_method: Option<String>,
}

/// Source snapshot and problem identity used for an editor-only Java compile.
/// The source is supplied by the editor so diagnostics never require writing
/// unsaved text back to the selected repository file.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckProblemDiagnosticsArgs {
    pub project_root: String,
    pub fully_qualified_class_name: String,
    #[serde(default)]
    pub test_method: Option<String>,
    pub source: String,
}

/// A path with changes in the selected repository.
///
/// `index_status` and `worktree_status` retain Git's two-column porcelain
/// status while `status` is the compact value used by the UI (for example,
/// `M`, `MM`, `A`, `D`, or `??`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileChange {
    pub path: String,
    pub status: String,
    pub index_status: String,
    pub worktree_status: String,
    pub original_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub commit_hash: String,
    pub message: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResult {
    pub output: String,
    pub branch: Option<String>,
}

/// Result of fast-forwarding the current branch to its upstream.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPullResult {
    /// Whether the branch moved to include upstream commits.
    pub updated: bool,
    pub output: String,
}

/// Output from the Gradle task injected by the editor for one problem run.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemTestResult {
    pub success: bool,
    pub phase: ProblemTestPhase,
    pub exit_code: Option<i32>,
    pub summary: ProblemTestSummary,
    pub tests: Vec<ProblemTestCase>,
    pub diagnostics: Vec<ProblemDiagnostic>,
    pub stdout: String,
    pub stderr: String,
}

/// Diagnostics produced by compiling the current editor snapshot.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemDiagnosticsResult {
    pub diagnostics: Vec<ProblemDiagnostic>,
}

/// An incremental update emitted while a problem test is running.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ProblemTestEvent {
    Started,
    Phase {
        phase: ProblemTestProgressPhase,
    },
    Log {
        stream: ProblemTestOutputStream,
        text: String,
    },
    TestStarted {
        test: ProblemTestProgressCase,
    },
    TestFinished {
        test: ProblemTestProgressCase,
    },
}

/// A phase reported before the authoritative final result is available.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemTestProgressPhase {
    Starting,
    Compiling,
    RunningTests,
    Finishing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemTestOutputStream {
    Stdout,
    Stderr,
}

/// The compact testcase shape used by live progress events.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemTestProgressCase {
    pub class_name: String,
    pub name: String,
    pub display_name: Option<String>,
    pub status: ProblemTestProgressStatus,
    pub duration_ms: Option<u64>,
    pub message: Option<String>,
    pub details: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemTestProgressStatus {
    Running,
    Passed,
    Failed,
    Skipped,
    Error,
}

/// The broad stage at which a problem run finished.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemTestPhase {
    Tests,
    Compilation,
    NoTests,
    Runner,
    Cancelled,
    TimedOut,
}

/// Counts and elapsed time for one problem run.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemTestSummary {
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
    pub errors: u32,
    pub duration_ms: u64,
}

/// One testcase from a JUnit XML report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemTestCase {
    pub class_name: String,
    pub name: String,
    pub status: ProblemTestStatus,
    pub duration_ms: Option<u64>,
    pub message: Option<String>,
    pub details: Option<String>,
    pub stdout: Option<String>,
    pub stderr: Option<String>,
    pub expected: Option<String>,
    pub actual: Option<String>,
    pub source_file: Option<String>,
    pub source_line: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemTestStatus {
    Passed,
    Failed,
    Skipped,
    Error,
}

/// A compiler or runner diagnostic associated with a problem run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemDiagnostic {
    pub severity: ProblemDiagnosticSeverity,
    pub file: Option<String>,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub message: String,
    pub source: Option<String>,
    pub caret: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProblemDiagnosticSeverity {
    Error,
    Warning,
    Info,
}
