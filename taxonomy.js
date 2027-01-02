// Public-safe, static DSA mindmap taxonomy (topics, patterns, sub-patterns, and colors).
//
// SECURITY NOTICE:
// - This file intentionally contains NO personal questions, notes, hints, URLs,
//   code, custom patterns, solved status, counts, or owner account information.
// - It is safe to serve to unauthenticated visitors in the read-only public preview.
(() => {
  'use strict';

  const RAW_TAXONOMY = `Arrays:Prefix Sum,Sliding Window,Kadane's / Subarray,Binary Search,Two Pointers,Hashing
String:Two Pointers,Pattern Matching (KMP),Anagram / Frequency Count,Palindromes
Hashing:Hash Map,Frequency Map,Count Distinct Elements,Group Anagrams,Two Sum
Stack:Monotonic Stack,Balanced Parentheses,Next Greater / Smaller,Min Stack
Queue / Deque:Sliding Window Maximum,First Negative in Window,Deque Optimization,Design Queue
Linked List:Pointer Techniques,Pointer Techniques › Fast-Slow,Pointer Techniques › Cycle Detection,Reversal,Merge Lists
Trees:Binary Tree Traversal,Binary Search Tree,Lowest Common Ancestor,Tree Construction
Recursion:Backtracking,Divide & Conquer,Tree / Graph Recursion,Memoization
Heap:Priority Queue,Top K Elements,Heapify / Heap Sort
Graphs:BFS,DFS,Shortest Path (Dijkstra),Topological Sort
Trie:Insert / Search,Prefix Problems,Word Break
Dynamic Programming:1D DP,2D DP,Knapsack DP,DP on Trees
Greedy:Activity Selection,Interval Scheduling,Huffman Coding
Bit Manipulation:Basic Operations,Counting Set Bits,XOR Tricks
Advanced Patterns:Two Pointers,Meet in the Middle,Sweep Line
Range Structures:Prefix Sum,Segment Tree,Fenwick Tree (BIT)`;

  const SPECIAL_PATTERN = 'Special Tricks & Observations';

  const topics = RAW_TAXONOMY.split('\n').map(line => {
    const [n, p] = line.split(':');
    const patterns = p.split(',');
    if (!patterns.includes(SPECIAL_PATTERN)) patterns.push(SPECIAL_PATTERN);
    return Object.freeze({
      n,
      p: Object.freeze(patterns)
    });
  });

  const colors = Object.freeze(
    '#E98270 #f2c66d #9bd69b #6fd3d0 #7cb8f7 #a7a4f5 #d39bea #f29ac0 #ff9f68 #cfe07a #70d6a8 #68c5ee #8fa8ff #c58ff0 #f585a5 #e5b48c'.split(' ')
  );

  window.DSA_PUBLIC_TAXONOMY = Object.freeze({
    topics: Object.freeze(topics),
    colors,
    specialPattern: SPECIAL_PATTERN
  });
})();
