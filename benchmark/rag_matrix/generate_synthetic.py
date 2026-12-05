#!/usr/bin/env python3
"""Create deterministic, synthetic course chunks and retrieval questions.

No project documents or user data are read. The benchmark is intentionally
English-only. Its ground truth is generated from the same explicit source
records as the synthetic corpus and is not an academic-content benchmark.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
from pathlib import Path

SEED = 20261205
SOURCE_REPLICAS = 2

# topic, subject, correct instructional claim, plausible misconception
FACTS = [
    ("Round-robin time quantum", "Operating Systems", "Round-robin scheduling gives each ready process a fixed time quantum and moves unfinished processes to the back of the ready queue.", "A process keeps the CPU until it voluntarily yields, regardless of the time quantum."),
    ("Shortest-job-first starvation", "Operating Systems", "Shortest-job-first scheduling can starve a long job when short jobs keep arriving; aging can gradually raise the long job's priority.", "Shortest-job-first guarantees every long job eventually runs without any arrivals assumption."),
    ("Process versus thread address space", "Operating Systems", "Threads in one process share its address space and open resources, while each thread keeps its own stack and register state.", "Threads in the same process always have separate virtual address spaces."),
    ("Page fault handling", "Operating Systems", "A page fault occurs when a process accesses a page that is not currently mapped as present; the operating system resolves or rejects the access.", "Every page fault is necessarily an invalid memory access that terminates the process."),
    ("LRU page replacement", "Operating Systems", "Least-recently-used replacement evicts the page whose most recent access is oldest among the resident pages.", "LRU evicts the page that has been resident in memory for the longest time, regardless of access."),
    ("Deadlock prevention", "Operating Systems", "Deadlock prevention makes at least one Coffman condition impossible, such as by requiring resources to be requested in a fixed order.", "Deadlock prevention detects a cycle only after all processes are blocked."),
    ("Virtual memory isolation", "Operating Systems", "Per-process virtual address spaces let the operating system isolate memory mappings while translating addresses to physical memory.", "All processes directly address the same physical addresses with no translation."),
    ("Copy-on-write fork", "Operating Systems", "Copy-on-write lets parent and child initially share read-only physical pages after fork, copying a page only when a write occurs.", "Fork eagerly copies every physical page before the child can run."),
    ("Semaphore wait and signal", "Operating Systems", "A semaphore wait operation decrements or blocks when unavailable, while signal increments availability and may wake a waiter.", "Both wait and signal only read a counter and never affect scheduling."),
    ("User mode and kernel mode", "Operating Systems", "User mode restricts privileged operations; a controlled system call transfers execution to kernel mode for protected services.", "User-mode code can directly execute every privileged device instruction."),
    ("B-tree range scans", "Database Systems", "B-tree leaves contain ordered key entries and are commonly linked, making a range scan continue efficiently from one leaf to the next.", "B-tree leaves are deliberately unordered so range scans must restart at the root for every key."),
    ("B+ tree internal nodes", "Database Systems", "B+ tree internal nodes guide searches with separator keys and child pointers, while records or record pointers are stored at the leaves.", "Every full database record must be stored in every internal B+ tree node."),
    ("Hash index range queries", "Database Systems", "A hash index supports equality lookup well but does not preserve key order for efficient range scans.", "A hash index orders keys, so it is always the best index for BETWEEN queries."),
    ("MVCC snapshot visibility", "Database Systems", "Multiversion concurrency control lets a transaction read row versions visible to its snapshot while concurrent transactions create newer versions.", "MVCC forces every reader to wait until all concurrent writers finish."),
    ("Write-ahead logging", "Database Systems", "Write-ahead logging records the change in durable log storage before the corresponding modified data page is written.", "The data page must always be flushed before its recovery log record."),
    ("Serializable isolation", "Database Systems", "Serializable isolation aims for committed transactions to have an outcome equivalent to some serial execution, sometimes by aborting conflicts.", "Serializable isolation means transactions execute one at a time with no overlap in wall-clock time."),
    ("Primary key semantics", "Database Systems", "A primary key uniquely identifies each row and cannot be null; a table has one primary-key constraint that may contain multiple columns.", "A primary key may contain duplicate tuples as long as each individual column differs."),
    ("Foreign key action", "Database Systems", "A foreign key enforces a relationship to a referenced candidate key, with configured actions controlling what happens when the referenced row changes.", "A foreign key automatically creates a one-to-one relationship and duplicates the parent row."),
    ("Normalization and update anomalies", "Database Systems", "Normalization decomposes relations to reduce redundancy and update anomalies, while keys and dependencies guide valid decomposition.", "Normalization intentionally duplicates every fact so updates can be made in several places."),
    ("Two-phase commit failure", "Database Systems", "Two-phase commit uses prepare and decision phases, but a participant can remain blocked if the coordinator fails after participants prepare.", "Two-phase commit guarantees participants can always decide independently when the coordinator is unreachable."),
    ("TCP retransmission timeout", "Computer Networks", "TCP retransmits data when its retransmission timer expires without the expected acknowledgment, with timeout estimation based on observed round-trip times.", "TCP retransmits every segment at a fixed interval even when acknowledgments arrive promptly."),
    ("TCP flow control window", "Computer Networks", "TCP receiver-advertised window communicates how much receive-buffer space the receiver can currently accept.", "The TCP receive window reports the sender's congestion level rather than receiver capacity."),
    ("Congestion versus flow control", "Computer Networks", "Flow control protects the receiver from an overflowing receive buffer, while congestion control responds to pressure in the network path.", "Flow control and congestion control are the same mechanism and protect only routers."),
    ("DNS recursive resolver", "Computer Networks", "A recursive DNS resolver follows referrals on behalf of a client and can cache answers according to their time to live.", "A recursive resolver can only return records already hard-coded on the client."),
    ("Longest-prefix routing", "Computer Networks", "IP forwarding selects the matching route with the longest network prefix because it is the most specific matching route.", "A router always selects the numerically largest destination network, even without matching its prefix."),
    ("TLS certificate validation", "Computer Networks", "A TLS client validates the certificate chain and checks that the certificate identity matches the intended server name.", "Encryption alone proves the peer identity even if its certificate is invalid."),
    ("HTTP idempotent method", "Computer Networks", "An idempotent HTTP method has the same intended effect on server state when the same request is repeated, though responses may differ.", "Idempotent means a request can never return an error when repeated."),
    ("NAT address translation", "Computer Networks", "Network address translation rewrites address information between network domains and often tracks transport mappings for return traffic.", "NAT encrypts application payloads and replaces the need for routing."),
    ("Dijkstra nonnegative edge condition", "Algorithms", "Dijkstra's shortest-path algorithm relies on nonnegative edge weights; a negative edge can invalidate its greedy finalization step.", "Dijkstra is guaranteed correct with arbitrary negative cycles because it revisits finalized vertices."),
    ("Breadth-first shortest paths", "Algorithms", "Breadth-first search finds shortest paths by edge count in an unweighted graph by exploring vertices in layers.", "Breadth-first search minimizes total numeric edge weight in every weighted graph."),
    ("Merge sort recurrence", "Algorithms", "Merge sort divides the input into halves, recursively sorts them, and merges in linear time, yielding O(n log n) time.", "Merge sort repeatedly inserts each item into a sorted list and therefore always runs in O(1) time."),
    ("Hash table load factor", "Algorithms", "A hash table's load factor is the number of stored entries divided by its capacity and affects collision behavior and resizing.", "The load factor is the number of hash functions multiplied by the table capacity."),
    ("Union-find path compression", "Algorithms", "Path compression makes nodes on a find path point closer to the representative, reducing future find costs when combined with union by rank or size.", "Path compression increases the tree height after each find operation."),
    ("Stable sorting", "Algorithms", "A stable sort preserves the relative order of records with equal sort keys.", "A stable sort guarantees the final output is sorted in constant time."),
    ("Binary search precondition", "Algorithms", "Binary search discards half the remaining search interval at each step and requires the searched range to be ordered under the comparison.", "Binary search works on any arbitrary unsorted array because it checks every element."),
    ("Topological ordering condition", "Algorithms", "A directed acyclic graph has a topological order in which every directed edge goes from an earlier vertex to a later one.", "A directed graph with a cycle always has a topological order that places every edge forward."),
    ("Dynamic programming overlap", "Algorithms", "Dynamic programming is useful when a problem has overlapping subproblems and optimal substructure, allowing stored subproblem results to be reused.", "Dynamic programming requires every subproblem to be independent and never repeated."),
    ("K-means objective", "Machine Learning", "K-means iteratively assigns points to the nearest centroid and updates centroids to reduce within-cluster squared distances.", "K-means directly optimizes classification accuracy using labeled classes."),
    ("Overfitting and generalization", "Machine Learning", "Overfitting occurs when a model fits training-specific patterns too closely and performs worse on unseen data; validation data helps detect it.", "Overfitting means training and test performance are equally strong on every new distribution."),
    ("Precision and recall", "Machine Learning", "Precision is the fraction of predicted positives that are correct, while recall is the fraction of actual positives that are found.", "Precision measures all actual positives found, and recall measures all predicted positives that are correct."),
    ("Regularization effect", "Machine Learning", "Regularization penalizes model complexity or large parameter values to discourage overfitting, trading fit against simplicity.", "Regularization always increases training accuracy without affecting model complexity."),
    ("Train validation test split", "Machine Learning", "Training data fits model parameters, validation data supports model selection, and a held-out test set estimates final generalization.", "The test set should be repeatedly used to select every hyperparameter during training."),
    ("Gradient descent learning rate", "Machine Learning", "The learning rate controls gradient-descent step size; a value that is too large can overshoot or diverge, while one too small slows progress.", "The learning rate changes the number of training labels and has no effect on optimization."),
    ("Confusion matrix", "Machine Learning", "A confusion matrix counts predicted versus actual classes and exposes false positives and false negatives by class.", "A confusion matrix contains only the model's parameter weights and no classification outcomes."),
    ("Data leakage", "Machine Learning", "Data leakage occurs when training or model selection uses information unavailable at prediction time, producing overly optimistic evaluation.", "Data leakage is simply a large training set with examples sampled randomly."),
    ("Precision recall tradeoff", "Machine Learning", "Changing a classification threshold can trade precision against recall because it changes which examples are labeled positive.", "A threshold change cannot affect precision or recall because model weights remain fixed."),
    ("Compiler lexical analysis", "Compiler Design", "Lexical analysis groups character sequences into tokens such as identifiers, keywords, and operators before parsing syntax.", "Lexical analysis builds the complete abstract syntax tree directly from raw characters."),
    ("Parser syntax tree", "Compiler Design", "A parser checks token order against grammar rules and builds a syntactic structure such as a parse tree or abstract syntax tree.", "A parser performs register allocation before it identifies grammatical structure."),
    ("Static single assignment", "Compiler Design", "Static single assignment form gives each variable version one definition and uses phi functions to merge values from control-flow paths.", "SSA requires each variable to have many assignments with no versioning."),
    ("Register allocation", "Compiler Design", "Register allocation maps program values to a limited set of machine registers and may spill some values to memory.", "Register allocation chooses source-language grammar productions for every token."),
    ("Cache locality", "Computer Architecture", "Temporal locality means recently accessed data is likely to be accessed again, while spatial locality concerns nearby addresses.", "Temporal locality means adjacent memory addresses are always accessed together."),
    ("Cache write-through", "Computer Architecture", "A write-through cache updates the lower-level memory on each cache write, simplifying consistency at the cost of write traffic.", "A write-through cache never sends writes to lower-level memory."),
    ("Pipeline data hazard", "Computer Architecture", "A read-after-write data hazard occurs when an instruction needs a result that an earlier instruction has not yet made available.", "A data hazard occurs only when two instructions use different registers."),
    ("Branch prediction penalty", "Computer Architecture", "A branch misprediction can require discarding wrongly fetched or executed speculative work and refilling the pipeline.", "A branch misprediction permanently changes the program's source code."),
    ("Amdahl's law", "Computer Architecture", "Amdahl's law limits total speedup by the fraction of work that remains serial even when the parallel portion is accelerated.", "Amdahl's law says any parallel program scales linearly without a serial fraction."),
    ("REST resource representation", "Software Engineering", "REST models application concepts as resources identified by URIs and uses a uniform interface to operate on their representations.", "REST requires every API to use a single POST endpoint with server-side sessions."),
    ("Unit versus integration tests", "Software Engineering", "Unit tests isolate a small component, whereas integration tests exercise interactions among components or services.", "Unit tests must always launch every production dependency and integration tests mock all boundaries."),
    ("Database transaction atomicity", "Software Engineering", "Atomicity means a transaction's grouped changes commit together or are rolled back as a unit.", "Atomicity means a transaction is visible to all readers before it commits."),
    ("Queue at-least-once delivery", "Distributed Systems", "At-least-once delivery may deliver a message more than once, so consumers should make handling idempotent or deduplicate messages.", "At-least-once delivery guarantees every message is received exactly once without retries."),
    ("CAP consistency availability", "Distributed Systems", "During a network partition, the CAP tradeoff concerns choosing between a consistency guarantee and availability of non-failing nodes.", "CAP says a distributed system can never provide consistency under any conditions."),
    ("Idempotency key", "Distributed Systems", "An idempotency key lets a service recognize retries of the same logical operation and avoid applying the side effect twice.", "An idempotency key is a password that encrypts every network packet."),
    ("Eventual consistency", "Distributed Systems", "Eventual consistency permits replicas to temporarily differ but promises convergence when updates stop and propagation succeeds.", "Eventual consistency guarantees every read immediately returns the newest global write."),
    ("Content hash integrity", "Security", "A cryptographic hash digest can help detect content changes, but a plain hash alone does not authenticate who produced the content.", "A public hash proves the identity and authorization of the person who created a file."),
    ("Prepared statement parameterization", "Security", "Parameterized SQL keeps values separate from query syntax, reducing injection risk when untrusted input is supplied as data.", "Escaping a string by concatenating it into SQL is always safer than binding a parameter."),
    ("Password salt", "Security", "A unique random salt stored with each password hash prevents identical passwords from sharing identical stored hashes and frustrates precomputed tables.", "A password salt is a secret encryption key that must be reused for every account."),
    ("Least privilege", "Security", "Least privilege grants a user or service only the permissions needed for its task and limits the impact of compromise.", "Least privilege gives every service administrator rights to reduce configuration work."),
    ("Public key signature verification", "Security", "A digital signature can be verified with the signer's public key to check integrity and possession of the corresponding private key.", "A digital signature encrypts a message so only the public key holder can read it."),
    ("Accessibility keyboard focus", "Human Computer Interaction", "Visible keyboard focus helps users understand which interactive control will receive keyboard input.", "Keyboard focus indicators should be removed because screen readers replace all visual feedback."),
    ("Semantic HTML controls", "Human Computer Interaction", "Native semantic HTML controls expose role and state information to browsers and assistive technologies.", "A clickable div automatically exposes the same keyboard and accessibility behavior as a button."),
    ("Color contrast", "Human Computer Interaction", "Sufficient text contrast improves readability for many users, including people with low vision or color-vision differences.", "Color alone is a reliable way to communicate status to every user."),
    ("User-centered usability testing", "Human Computer Interaction", "Usability testing observes representative users attempting realistic tasks to find interaction problems.", "Usability testing only measures whether source code passes a compiler."),
]

COURSES = [
    ("CSE", "Computer Science", 3, "A"), ("CSE", "Computer Science", 5, "B"),
    ("IT", "Information Technology", 3, "B"), ("IT", "Information Technology", 5, "A"),
    ("ECE", "Electronics and Communication", 3, "A"), ("ECE", "Electronics and Communication", 5, "B"),
    ("AI", "Artificial Intelligence", 3, "B"), ("AI", "Artificial Intelligence", 5, "A"),
    ("SE", "Software Engineering", 3, "A"), ("SE", "Software Engineering", 5, "B"),
    ("DS", "Data Science", 3, "B"), ("DS", "Data Science", 5, "A"),
]


def make_id(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:16]


def generate():
    rng = random.Random(SEED)
    chunks: list[dict] = []
    questions: list[dict] = []
    targets_by_scope: dict[tuple[str, int, str], list[dict]] = {}
    for stream, course, semester, section in COURSES:
        targets = []
        for idx, (topic, subject, claim, misconception) in enumerate(FACTS):
            module = f"Module {1 + idx // 8}"
            doc_id = make_id(f"{stream}:{semester}:{section}:{topic}")
            target_ids = []
            target = None
            for replica in range(SOURCE_REPLICAS):
                source = "lecture notes" if replica == 0 else "revision handout"
                target_id = make_id(f"target:{stream}:{semester}:{section}:{topic}:{replica}")
                text = (f"{source.title()} for {course}, semester {semester}. Subject: {subject}. "
                        f"Topic: {topic}. {claim} The syllabus takeaway is to distinguish the mechanism from common misconceptions.")
                target = {"id": target_id, "document_id": f"{doc_id}-{replica + 1}", "text": text, "topic": topic,
                          "subject": subject, "stream": stream, "semester": semester, "section": section,
                          "module": module, "kind": "gold", "replica": replica}
                chunks.append(target)
                target_ids.append(target_id)
            targets.append((target, misconception, idx, target_ids))
        targets_by_scope[(stream, semester, section)] = targets

    # Eight hard negatives per target: near-topic statements, misconception
    # claims, and lexical distractors. All are explicitly synthetic.
    for stream, course, semester, section in COURSES:
        targets = targets_by_scope[(stream, semester, section)]
        for target, misconception, idx, target_ids in targets:
            same_subject = [x[0] for x in targets if x[0]["subject"] == target["subject"] and x[0]["id"] != target["id"]]
            neighbor = same_subject[(idx + 3) % len(same_subject)] if same_subject else targets[(idx + 1) % len(targets)][0]
            distractor_texts = [
                f"Course pack: {course}, semester {semester}. Subject: {target['subject']}. Topic: {target['topic']}. "
                f"A deliberately incorrect synthetic note claims: {misconception} This sentence is a benchmark hard negative, not course guidance.",
                f"Course pack: {course}, semester {semester}. Subject: {target['subject']}. "
                f"Related topic: {neighbor['topic']}. {neighbor['text'].split('Topic: ', 1)[-1]} This discusses a neighboring concept, not {target['topic']}.",
                f"Synthetic revision note about {target['topic']}: students often confuse {target['subject'].lower()} terminology, but the explanation belongs to a different module and does not state the requested mechanism.",
                f"Module note: {target['topic']} appears in a comparison of {neighbor['topic']} and another concept. The passage lists terminology without describing the requested rule.",
                f"Question bank item: Which statement about {target['topic']} is false? Distractor: {misconception} Answer key: the distractor is false; consult the dedicated explanation for the actual rule.",
                f"Course pack: {course}, semester {semester}. Subject: {target['subject']}. Topic: {neighbor['topic']}. "
                f"This synthetic distractor repeats words such as {target['topic'].split()[0]} and {target['subject']} but gives no evidence for the target question.",
                f"Study guide for {target['subject']}: {target['topic']} is mentioned alongside {neighbor['topic']}; this note intentionally omits the requested definition and is not a gold passage.",
                f"Synthetic cross-reference: compare {target['topic']} with {neighbor['topic']}. Do not infer the target answer from the neighboring topic; this passage is intentionally incomplete.",
            ]
            for replica in range(SOURCE_REPLICAS):
                for n, distractor_text in enumerate(distractor_texts):
                    source = "lecture notes" if replica == 0 else "revision handout"
                    chunks.append({"id": make_id(f"neg:{target_ids[replica]}:{n}"), "document_id": f"{target['document_id']}-{replica + 1}",
                                   "text": f"{source.title()}. {distractor_text}", "topic": target["topic"], "subject": target["subject"],
                                   "stream": stream, "semester": semester, "section": section,
                                   "module": target["module"], "kind": "hard_negative", "replica": replica})

    templates = [
        ("direct", lambda t, c, m: f"In the {t} topic, what mechanism should I remember?"),
        ("paraphrase", lambda t, c, m: f"How does the course explain {t}, and what does it do?"),
        ("misconception", lambda t, c, m: f"Is it true that {m} What is the correct rule for {t}?"),
        ("reasoning", lambda t, c, m: f"Given the course's explanation of {t}, which behavior follows from the mechanism?"),
    ]
    for stream, course, semester, section in COURSES:
        targets = targets_by_scope[(stream, semester, section)]
        for idx, (target, misconception, _, target_ids) in enumerate(targets):
            for kind, render in templates:
                qid = make_id(f"q:{target['id']}:{kind}")
                questions.append({"id": qid, "query": render(target["topic"], target["text"], misconception),
                                  "scope": {"stream": stream, "semester": semester, "section": section,
                                            "subject": target["subject"]},
                                  "gold_ids": target_ids, "scenario": kind})

    # Unanswerable questions deliberately share topical vocabulary with the
    # corpus, but ask for fictional concepts absent from every source chunk.
    for i in range(120):
        stream, course, semester, section = COURSES[i % len(COURSES)]
        subjects = sorted({x[1] for x in FACTS})
        subj = subjects[i % len(subjects)]
        invented = f"ZXQ-{i:04d} theorem"  # stable marker, no corresponding source passage
        questions.append({"id": make_id(f"unsupported:{i}"),
                          "query": f"According to the {subj} materials, what proof establishes the {invented} and how does it work?",
                          "scope": {"stream": stream, "semester": semester, "section": section, "subject": subj},
                          "gold_ids": [], "scenario": "unsupported"})

    rng.shuffle(chunks)
    rng.shuffle(questions)
    return chunks, questions


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out-dir", type=Path, default=Path(__file__).parent / "data")
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    chunks, questions = generate()
    for name, records in [("chunks.jsonl", chunks), ("queries.jsonl", questions)]:
        path = args.out_dir / name
        with path.open("w", encoding="utf-8") as f:
            for record in records:
                f.write(json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n")
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        print(json.dumps({"path": str(path), "records": len(records), "sha256": digest}))
    print(json.dumps({"seed": SEED, "streams": len(COURSES), "base_facts": len(FACTS),
                      "source_replicas": SOURCE_REPLICAS,
                      "gold_chunks": len(COURSES) * len(FACTS) * SOURCE_REPLICAS,
                      "hard_negatives": len(chunks) - len(COURSES) * len(FACTS) * SOURCE_REPLICAS,
                      "answerable_queries": len(COURSES) * len(FACTS) * 4,
                      "unsupported_queries": 120}))


if __name__ == "__main__":
    main()
