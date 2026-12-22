import com.sun.source.tree.ClassTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.MethodTree;
import com.sun.source.tree.Tree;
import com.sun.source.util.JavacTask;
import java.io.File;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.zip.ZipFile;
import javax.lang.model.element.Element;
import javax.lang.model.element.ElementKind;
import javax.lang.model.element.ExecutableElement;
import javax.lang.model.element.Modifier;
import javax.lang.model.element.TypeElement;
import javax.lang.model.element.TypeParameterElement;
import javax.lang.model.element.VariableElement;
import javax.lang.model.type.ArrayType;
import javax.lang.model.type.DeclaredType;
import javax.lang.model.type.ExecutableType;
import javax.lang.model.type.IntersectionType;
import javax.lang.model.type.TypeKind;
import javax.lang.model.type.TypeMirror;
import javax.lang.model.type.TypeVariable;
import javax.lang.model.type.WildcardType;
import javax.lang.model.util.ElementFilter;
import javax.lang.model.util.Elements;
import javax.lang.model.util.Types;
import javax.tools.JavaCompiler;
import javax.tools.JavaFileObject;
import javax.tools.SimpleJavaFileObject;
import javax.tools.StandardJavaFileManager;
import javax.tools.StandardLocation;
import javax.tools.ToolProvider;

/**
 * Writes src/java-types/library-data.ts, the bundled signature table of the Java type engine.
 *
 * The JDK classes are those of Java 17 whatever JDK this runs on: the test runner compiles with that one, where a newer
 * method such as `List.removeLast()` does not exist.
 *
 * Run from the repository root with a full JDK 21 (its lib/src.zip supplies parameter names):
 *
 *   java scripts/java-types/GenerateLibraryTable.java src/java-types/library-data.ts <assertj-core.jar:junit-jupiter-api.jar>
 *
 * The second argument is the class path that holds AssertJ and JUnit; without it their entries are left out.
 *
 * Format, one class per block, one member per line:
 *
 *   @<kind><qualified name><type parameters>|<supertypes separated by ;>
 *   -<name> <type>          instance field        =<name> <type>          static field
 *   .<name><T>(params)<ret> instance method       :<name><T>(params)<ret> static method
 *   !<name><T>(params)<ret> abstract method       +<T>(params)            constructor
 *
 * kind is c(lass), i(nterface), e(num), r(ecord) or @ (annotation), in upper case when the class is abstract.
 * A line `?` says that the members are left out. A `#` before a member marks it protected. A member with an empty name repeats the name of the line before it.
 * Types are written by simple name (`Map.Entry`) when the table contains them, and qualified otherwise.
 * Members that only repeat an inherited signature are omitted.
 */
public class GenerateLibraryTable {
    private static final String JAVA_RELEASE = "17";
    private static final Map<String, String> PACKAGES = new LinkedHashMap<>();

    static {
        PACKAGES.put("java.lang", "Object String StringBuilder StringBuffer CharSequence Character Integer Long Short Byte "
            + "Double Float Boolean Number Math StrictMath System Thread Runnable Runtime Iterable Comparable Cloneable "
            + "AutoCloseable Appendable Readable Record Enum Void Class ClassLoader Package ThreadLocal StackTraceElement Throwable Exception RuntimeException "
            + "Error AssertionError ArithmeticException ArrayIndexOutOfBoundsException ArrayStoreException ClassCastException "
            + "CloneNotSupportedException IllegalArgumentException IllegalStateException IndexOutOfBoundsException "
            + "InterruptedException NegativeArraySizeException NullPointerException NumberFormatException OutOfMemoryError "
            + "SecurityException StackOverflowError StringIndexOutOfBoundsException UnsupportedOperationException VirtualMachineError "
            + "ReflectiveOperationException ClassNotFoundException "
            + "Override Deprecated FunctionalInterface SafeVarargs SuppressWarnings");
        PACKAGES.put("java.util", "AbstractCollection AbstractList AbstractMap AbstractQueue AbstractSequentialList AbstractSet "
            + "ArrayDeque ArrayList Arrays Base64 BitSet Calendar Collection Collections Comparator Date Deque Dictionary "
            + "DoubleSummaryStatistics EnumMap EnumSet Enumeration Formatter GregorianCalendar HashMap HashSet Hashtable HexFormat IdentityHashMap "
            + "IntSummaryStatistics Iterator LinkedHashMap LinkedHashSet LinkedList List ListIterator Locale LongSummaryStatistics "
            + "Map NavigableMap NavigableSet Objects Optional OptionalDouble OptionalInt OptionalLong PrimitiveIterator "
            + "PriorityQueue Properties Queue Random RandomAccess Scanner Set "
            + "SortedMap SortedSet Spliterator Spliterators SplittableRandom Stack StringJoiner StringTokenizer Timer TimerTask "
            + "TreeMap TreeSet UUID Vector WeakHashMap ConcurrentModificationException EmptyStackException "
            + "InputMismatchException MissingResourceException NoSuchElementException");
        PACKAGES.put("java.util.function", "*");
        PACKAGES.put("java.util.stream", "*");
        PACKAGES.put("java.util.random", "RandomGenerator");
        PACKAGES.put("java.util.regex", "MatchResult Matcher Pattern PatternSyntaxException");
        PACKAGES.put("java.util.concurrent", "ArrayBlockingQueue BlockingDeque BlockingQueue BrokenBarrierException Callable "
            + "CancellationException CompletableFuture CompletionException CompletionStage ConcurrentHashMap ConcurrentLinkedDeque ConcurrentLinkedQueue "
            + "ConcurrentMap ConcurrentNavigableMap ConcurrentSkipListMap ConcurrentSkipListSet CopyOnWriteArrayList "
            + "CopyOnWriteArraySet CountDownLatch CyclicBarrier DelayQueue Delayed Exchanger ExecutionException Executor "
            + "ExecutorService Executors ForkJoinPool ForkJoinTask Future FutureTask LinkedBlockingDeque LinkedBlockingQueue Phaser "
            + "PriorityBlockingQueue RecursiveAction RecursiveTask RunnableFuture ScheduledExecutorService ScheduledFuture Semaphore "
            + "SynchronousQueue ThreadFactory ThreadLocalRandom ThreadPoolExecutor TimeUnit TimeoutException");
        PACKAGES.put("java.util.concurrent.atomic", "AtomicBoolean AtomicInteger AtomicIntegerArray AtomicLong AtomicLongArray "
            + "AtomicReference AtomicReferenceArray DoubleAdder LongAdder");
        PACKAGES.put("java.util.concurrent.locks", "Condition Lock LockSupport ReadWriteLock ReentrantLock ReentrantReadWriteLock StampedLock");
        PACKAGES.put("java.math", "BigDecimal BigInteger MathContext RoundingMode");
        PACKAGES.put("java.io", "BufferedInputStream BufferedOutputStream BufferedReader BufferedWriter ByteArrayInputStream ByteArrayOutputStream Closeable "
            + "DataInputStream DataOutputStream EOFException File FileInputStream FileNotFoundException FileOutputStream FileReader FileWriter "
            + "FilterInputStream FilterOutputStream Flushable IOException InputStream InputStreamReader OutputStream OutputStreamWriter "
            + "PrintStream PrintWriter Reader Serializable StreamTokenizer StringReader StringWriter UncheckedIOException Writer");
        PACKAGES.put("java.net", "URL");
        PACKAGES.put("java.text", "DecimalFormat Format NumberFormat");
        PACKAGES.put("java.time", "DayOfWeek Duration Instant LocalDate LocalDateTime LocalTime Month");
        PACKAGES.put("java.time.temporal", "ChronoUnit");
        PACKAGES.put("java.nio.file", "Files Path Paths");
        PACKAGES.put("org.junit.jupiter.api", "Assertions BeforeEach AfterEach BeforeAll AfterAll DisplayName Disabled RepeatedTest Test Timeout");
        PACKAGES.put("org.junit.jupiter.api.function", "Executable ThrowingSupplier");
        PACKAGES.put("org.junit.jupiter.params", "ParameterizedTest");
        PACKAGES.put("org.assertj.core.api", "Assertions AbstractAssert AbstractObjectAssert ObjectAssert AbstractComparableAssert "
            + "AbstractBooleanAssert AbstractCharacterAssert AbstractIntegerAssert AbstractLongAssert AbstractDoubleAssert "
            + "AbstractCharSequenceAssert AbstractStringAssert AbstractArrayAssert AbstractEnumerableAssert AbstractIterableAssert "
            + "AbstractCollectionAssert AbstractListAssert FactoryBasedNavigableListAssert ListAssert IterableAssert CollectionAssert "
            + "AbstractMapAssert MapAssert AbstractIntArrayAssert AbstractLongArrayAssert AbstractCharArrayAssert "
            + "AbstractDoubleArrayAssert AbstractBooleanArrayAssert AbstractObjectArrayAssert ObjectArrayAssert "
            + "Int2DArrayAssert Char2DArrayAssert Object2DArrayAssert Abstract2DArrayAssert AbstractThrowableAssert "
            + "AbstractOptionalAssert OptionalAssert GenericComparableAssert AbstractUniversalComparableAssert "
            + "Assert Descriptable ExtensionPoints EnumerableAssert ObjectEnumerableAssert ArraySortedAssert NumberAssert FloatingPointNumberAssert ComparableAssert IndexedObjectEnumerableAssert");
        PACKAGES.put("org.assertj.core.data", "Offset Percentage Index MapEntry");
    }

    /** Listed for their place in the hierarchy only. */
    private static final Set<String> MEMBERLESS = Set.of("java.util.Calendar", "java.util.GregorianCalendar", "java.util.HexFormat",
        "java.util.Properties", "java.lang.Runtime", "java.lang.StrictMath", "java.nio.file.Files", "java.nio.file.Path");

    private final Elements elements;
    private final Types types;
    private final Map<String, String> shortNames = new HashMap<>();
    private final Map<String, Map<String, List<String>>> parameterNames;
    private final Set<String> listed = new LinkedHashSet<>();

    GenerateLibraryTable(JavacTask task, Map<String, Map<String, List<String>>> parameterNames) {
        this.elements = task.getElements();
        this.types = task.getTypes();
        this.parameterNames = parameterNames;
    }

    public static void main(String[] args) throws Exception {
        String classPath = args.length > 1 ? args[1] : "";
        JavaCompiler compiler = ToolProvider.getSystemJavaCompiler();
        StandardJavaFileManager files = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8);
        files.setLocation(StandardLocation.CLASS_PATH, java.util.Arrays.stream(classPath.split(File.pathSeparator))
            .filter(entry -> !entry.isEmpty()).map(File::new).collect(Collectors.toList()));
        JavacTask task = (JavacTask) compiler.getTask(null, files, null, List.of("-proc:none", "--release", JAVA_RELEASE), null,
            List.of(source("Empty.java", "class Empty {}")));
        task.analyze();
        GenerateLibraryTable generator = new GenerateLibraryTable(task, readParameterNames(compiler));
        String table = generator.table();
        Files.writeString(Path.of(args[0]), "/** Generated by scripts/java-types/GenerateLibraryTable.java; do not edit. */\n"
            + "export const JAVA_LIBRARY_TABLE = `\n" + table + "`\n");
        System.err.println(generator.listed.size() + " classes, " + table.length() + " characters");
    }

    private static JavaFileObject source(String name, String text) {
        return new SimpleJavaFileObject(URI.create("string:///" + name), JavaFileObject.Kind.SOURCE) {
            @Override public CharSequence getCharContent(boolean ignoreEncodingErrors) { return text; }
        };
    }

    /** Parameter names by class and then by `name(simple parameter types)`, read from the JDK's own sources. */
    private static Map<String, Map<String, List<String>>> readParameterNames(JavaCompiler compiler) throws Exception {
        Map<String, Map<String, List<String>>> result = new HashMap<>();
        Path archive = Path.of(System.getProperty("java.home"), "lib", "src.zip");
        if (!Files.exists(archive)) throw new IllegalStateException("No JDK sources at " + archive);
        List<JavaFileObject> sources = new ArrayList<>();
        try (ZipFile zip = new ZipFile(archive.toFile())) {
            for (Map.Entry<String, String> entry : PACKAGES.entrySet()) {
                String folder = "java.base/" + entry.getKey().replace('.', '/') + "/";
                var iterator = zip.entries().asIterator();
                while (iterator.hasNext()) {
                    var file = iterator.next();
                    String name = file.getName();
                    if (!name.startsWith(folder) || !name.endsWith(".java") || name.indexOf('/', folder.length()) >= 0) continue;
                    sources.add(source(name, new String(zip.getInputStream(file).readAllBytes(), StandardCharsets.UTF_8)));
                }
            }
        }
        JavacTask task = (JavacTask) compiler.getTask(null, null, diagnostic -> { }, List.of("-proc:none"), null, sources);
        for (CompilationUnitTree unit : task.parse()) {
            String packageName = unit.getPackageName() == null ? "" : unit.getPackageName().toString();
            for (Tree type : unit.getTypeDecls()) {
                if (type instanceof ClassTree) collectParameterNames(packageName, (ClassTree) type, result);
            }
        }
        return result;
    }

    private static void collectParameterNames(String prefix, ClassTree type, Map<String, Map<String, List<String>>> result) {
        String name = prefix + "." + type.getSimpleName();
        Map<String, List<String>> methods = result.computeIfAbsent(name, key -> new HashMap<>());
        for (Tree member : type.getMembers()) {
            if (member instanceof ClassTree) collectParameterNames(name, (ClassTree) member, result);
            if (!(member instanceof MethodTree)) continue;
            MethodTree method = (MethodTree) member;
            String key = method.getName() + method.getParameters().stream()
                .map(parameter -> simple(parameter.getType().toString())).collect(Collectors.joining(",", "(", ")"));
            methods.put(key, method.getParameters().stream().map(parameter -> parameter.getName().toString())
                .collect(Collectors.toList()));
        }
    }

    /** `java.util.Map.Entry<K, V>...` -> `Entry[]`. */
    private static String simple(String type) {
        StringBuilder result = new StringBuilder();
        int depth = 0;
        for (char c : type.replaceAll("@[\\w.]+(\\([^)]*\\))?\\s*", "").replace("...", "[]").toCharArray()) {
            if (c == '<') depth++;
            else if (c == '>') depth--;
            else if (depth == 0 && !Character.isWhitespace(c)) result.append(c);
        }
        return result.substring(result.lastIndexOf(".") + 1);
    }

    private String table() {
        List<TypeElement> classes = new ArrayList<>();
        for (Map.Entry<String, String> entry : PACKAGES.entrySet()) {
            var packageElement = elements.getPackageElement(entry.getKey());
            if (packageElement == null) continue;
            List<TypeElement> found = entry.getValue().equals("*")
                ? ElementFilter.typesIn(packageElement.getEnclosedElements()).stream()
                    .sorted(Comparator.comparing(type -> type.getSimpleName().toString())).collect(Collectors.toList())
                : java.util.Arrays.stream(entry.getValue().split(" "))
                    .map(name -> elements.getTypeElement(entry.getKey() + "." + name))
                    .filter(type -> type != null).collect(Collectors.toList());
            for (TypeElement type : found) addWithNested(type, classes);
        }
        for (TypeElement type : classes) {
            String qualified = type.getQualifiedName().toString();
            String shortName = shortName(type);
            // The first owner keeps the simple name; a later one is written in full.
            if (!shortNames.containsValue(shortName)) shortNames.put(qualified, shortName);
            listed.add(qualified);
        }
        StringBuilder result = new StringBuilder();
        for (TypeElement type : classes) writeClass(type, result);
        return result.toString();
    }

    private void addWithNested(TypeElement type, List<TypeElement> classes) {
        if (!type.getModifiers().contains(Modifier.PUBLIC)) return;
        classes.add(type);
        if (type.getQualifiedName().toString().startsWith("org.")) return;
        for (TypeElement nested : ElementFilter.typesIn(type.getEnclosedElements())) {
            if (!nested.getSimpleName().toString().startsWith("Unicode")) addWithNested(nested, classes);
        }
    }

    private static String shortName(TypeElement type) {
        String name = type.getSimpleName().toString();
        for (Element owner = type.getEnclosingElement(); owner instanceof TypeElement; owner = owner.getEnclosingElement()) {
            name = owner.getSimpleName() + "." + name;
        }
        return name;
    }

    private void writeClass(TypeElement type, StringBuilder result) {
        String qualified = type.getQualifiedName().toString();
        boolean isInterface = type.getKind().isInterface();
        char kind = switch (type.getKind()) {
            case INTERFACE -> 'i';
            case ENUM -> 'e';
            case RECORD -> 'r';
            case ANNOTATION_TYPE -> '@';
            default -> 'c';
        };
        if (type.getModifiers().contains(Modifier.ABSTRACT) && !isInterface) kind = Character.toUpperCase(kind);
        List<String> supertypes = new ArrayList<>();
        if (type.getSuperclass().getKind() == TypeKind.DECLARED) supertypes.addAll(visible(type.getSuperclass()));
        for (TypeMirror supertype : type.getInterfaces()) supertypes.addAll(visible(supertype));
        supertypes.removeIf(name -> name.equals("Object"));
        supertypes = supertypes.stream().distinct().collect(Collectors.toList());
        // Nested types keep a `$` so that the reader can tell the package from the outer class.
        result.append('@').append(kind).append(elements.getBinaryName(type)).append(typeParameters(type.getTypeParameters()))
            .append('|').append(String.join(";", supertypes)).append('\n');
        if (MEMBERLESS.contains(qualified)) {
            result.append("?\n");
            return;
        }
        String previous = "";
        for (VariableElement field : ElementFilter.fieldsIn(type.getEnclosedElements())) {
            if (!field.getModifiers().contains(Modifier.PUBLIC)) continue;
            result.append(field.getModifiers().contains(Modifier.STATIC) ? '=' : '-')
                .append(field.getSimpleName()).append(' ').append(text(field.asType())).append('\n');
        }
        List<ExecutableElement> methods = new ArrayList<>(ElementFilter.constructorsIn(type.getEnclosedElements()));
        methods.addAll(ElementFilter.methodsIn(type.getEnclosedElements()));
        for (TypeElement hidden : supertypes(type)) {
            if (hidden.getModifiers().contains(Modifier.PUBLIC) || hidden.getKind().isInterface()) continue;
            for (ExecutableElement inherited : ElementFilter.methodsIn(hidden.getEnclosedElements())) {
                if (methods.stream().noneMatch(method -> elements.overrides(method, inherited, type))) methods.add(inherited);
            }
        }
        methods.removeIf(method -> !isVisible(method) || isRedundant(type, method)
            || type.getKind() == ElementKind.ENUM && isEnumBuiltIn(method)
            || qualified.equals("org.assertj.core.api.Assertions") && !method.getSimpleName().toString()
                .matches("assertThat|assertThatThrownBy|assertThatCode|catchThrowable(OfType)?|within|withinPercentage|offset|entry|tuple|fail")
            || qualified.equals("org.junit.jupiter.api.Assertions") && !method.getSimpleName().toString()
                .matches("assert(Not)?(Equals|Null|Same)|assertTrue|assertFalse|assertArrayEquals|assertIterableEquals"
                    + "|assertThrows|assertDoesNotThrow|assertTimeout|assertAll|assertInstanceOf|fail"));
        methods.sort(Comparator.comparing((ExecutableElement method) -> method.getKind() != ElementKind.CONSTRUCTOR)
            .thenComparing(method -> method.getSimpleName().toString()));
        for (ExecutableElement method : methods) {
            if (method.getModifiers().contains(Modifier.PROTECTED)) result.append('#');
            String name = method.getKind() == ElementKind.CONSTRUCTOR ? "" : method.getSimpleName().toString();
            result.append(method.getKind() == ElementKind.CONSTRUCTOR ? '+' : method.getModifiers().contains(Modifier.STATIC) ? ':'
                : method.getModifiers().contains(Modifier.ABSTRACT) ? '!' : '.');
            if (!name.equals(previous)) result.append(name);
            previous = name;
            result.append(typeParameters(method.getTypeParameters())).append('(');
            List<String> names = parameterNames((TypeElement) method.getEnclosingElement(), method);
            for (int index = 0; index < method.getParameters().size(); index++) {
                if (index > 0) result.append(',');
                String parameter = text(method.getParameters().get(index).asType());
                if (method.isVarArgs() && index == method.getParameters().size() - 1) {
                    parameter = parameter.substring(0, parameter.length() - 2) + "...";
                }
                result.append(parameter);
                if (names != null) result.append(' ').append(names.get(index));
            }
            result.append(')');
            if (method.getKind() != ElementKind.CONSTRUCTOR) result.append(text(method.getReturnType()));
            result.append('\n');
        }
    }

    /** A supertype the reader can use: the type itself, or the listed supertypes of a hidden one. */
    private List<String> visible(TypeMirror type) {
        TypeElement element = (TypeElement) types.asElement(type);
        if (listed.contains(element.getQualifiedName().toString())) return List.of(text(type));
        List<String> result = new ArrayList<>();
        for (TypeMirror supertype : types.directSupertypes(type)) {
            if (supertype.getKind() == TypeKind.DECLARED) result.addAll(visible(supertype));
        }
        return result.stream().distinct().collect(Collectors.toList());
    }

    private static boolean isVisible(ExecutableElement method) {
        Set<Modifier> modifiers = method.getModifiers();
        return modifiers.contains(Modifier.PUBLIC) || modifiers.contains(Modifier.PROTECTED);
    }

    private static boolean isEnumBuiltIn(ExecutableElement method) {
        String name = method.getSimpleName().toString();
        return name.equals("values") && method.getParameters().isEmpty()
            || name.equals("valueOf") && method.getParameters().size() == 1;
    }

    /** Whether a supertype in the table already declares the method with the same types. */
    private boolean isRedundant(TypeElement owner, ExecutableElement method) {
        if (method.getKind() == ElementKind.CONSTRUCTOR || method.getModifiers().contains(Modifier.STATIC)) return false;
        boolean isAbstract = method.getModifiers().contains(Modifier.ABSTRACT);
        DeclaredType self = (DeclaredType) owner.asType();
        for (TypeElement supertype : supertypes(owner)) {
            if (!listed.contains(supertype.getQualifiedName().toString())) continue;
            for (ExecutableElement inherited : ElementFilter.methodsIn(supertype.getEnclosedElements())) {
                if (!elements.overrides(method, inherited, owner)) continue;
                boolean fromObject = supertype.getQualifiedName().contentEquals("java.lang.Object");
                if (owner.getKind().isInterface() && !fromObject
                    && isAbstract != inherited.getModifiers().contains(Modifier.ABSTRACT)) continue;
                if (method.getModifiers().contains(Modifier.PUBLIC) != inherited.getModifiers().contains(Modifier.PUBLIC)) continue;
                ExecutableType seen = (ExecutableType) types.asMemberOf(self, inherited);
                if (sameReturn(method, seen)) return true;
            }
        }
        return false;
    }

    private boolean sameReturn(ExecutableElement method, ExecutableType inherited) {
        TypeMirror returned = method.getReturnType();
        TypeMirror other = inherited.getReturnType();
        if (types.isSameType(returned, other)) return true;
        // Generic methods declare their own type variables, so compare the text of methods with equal lists.
        return !method.getTypeParameters().isEmpty()
            && typeParameters(method.getTypeParameters()).equals(inherited.getTypeVariables().stream()
                .map(variable -> typeParameter((TypeParameterElement) variable.asElement())).collect(Collectors.joining(",", "<", ">")))
            && text(returned).equals(text(other));
    }

    private Set<TypeElement> supertypes(TypeElement type) {
        Set<TypeElement> result = new LinkedHashSet<>();
        List<TypeMirror> pending = new ArrayList<>(types.directSupertypes(type.asType()));
        while (!pending.isEmpty()) {
            TypeMirror next = pending.remove(0);
            if (next.getKind() != TypeKind.DECLARED || !result.add((TypeElement) types.asElement(next))) continue;
            pending.addAll(types.directSupertypes(next));
        }
        if (type.getKind().isInterface()) result.add(elements.getTypeElement("java.lang.Object"));
        return result;
    }

    private List<String> parameterNames(TypeElement type, ExecutableElement method) {
        if (method.getParameters().isEmpty()) return null;
        String key = (method.getKind() == ElementKind.CONSTRUCTOR ? "<init>" : method.getSimpleName().toString())
            + method.getParameters().stream().map(parameter -> simple(parameter.asType().toString()))
                .collect(Collectors.joining(",", "(", ")"));
        List<String> names = parameterNames.getOrDefault(type.getQualifiedName().toString(), Map.of()).get(key);
        if (names != null) return names;
        names = method.getParameters().stream().map(parameter -> parameter.getSimpleName().toString()).collect(Collectors.toList());
        if (names.stream().anyMatch(name -> name.matches("arg\\d+"))) {
            if (type.getQualifiedName().toString().startsWith("java.")) System.err.println("no names: " + type + "." + key);
            return null;
        }
        return names;
    }

    private String typeParameters(List<? extends TypeParameterElement> parameters) {
        return parameters.isEmpty() ? "" : parameters.stream().map(this::typeParameter).collect(Collectors.joining(",", "<", ">"));
    }

    private String typeParameter(TypeParameterElement parameter) {
        String bounds = parameter.getBounds().stream().map(this::text).filter(bound -> !bound.equals("Object"))
            .collect(Collectors.joining("&"));
        return parameter.getSimpleName() + (bounds.isEmpty() ? "" : ":" + bounds);
    }

    private String text(TypeMirror type) {
        switch (type.getKind()) {
            case ARRAY: return text(((ArrayType) type).getComponentType()) + "[]";
            case TYPEVAR: return ((TypeVariable) type).asElement().getSimpleName().toString();
            case INTERSECTION: return ((IntersectionType) type).getBounds().stream().map(this::text).collect(Collectors.joining("&"));
            case WILDCARD: {
                WildcardType wildcard = (WildcardType) type;
                if (wildcard.getExtendsBound() != null) return "?+" + text(wildcard.getExtendsBound());
                return wildcard.getSuperBound() != null ? "?-" + text(wildcard.getSuperBound()) : "?";
            }
            case DECLARED: {
                DeclaredType declared = (DeclaredType) type;
                String qualified = ((TypeElement) declared.asElement()).getQualifiedName().toString();
                return shortNames.getOrDefault(qualified, qualified) + (declared.getTypeArguments().isEmpty() ? ""
                    : declared.getTypeArguments().stream().map(this::text).collect(Collectors.joining(",", "<", ">")));
            }
            default: return type.toString();
        }
    }
}
