from __future__ import annotations

import contextlib
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


SKILL = Path(__file__).resolve().parents[1]
SCRIPTS = SKILL / "scripts"
if str(SCRIPTS) not in sys.path:
    sys.path.insert(0, str(SCRIPTS))

import check_environment
import manager_contract


class RequirementsDiscoveryPolicyTests(unittest.TestCase):
    def test_capability_implementation_mapping_is_machine_readable(self) -> None:
        mapping = manager_contract.load_policy()["requirementsDiscovery"][
            "capabilityImplementationMapping"
        ]
        self.assertEqual(mapping["defaultMode"], "manager-selects-minimal-fit")
        self.assertFalse(mapping["rolePresenceCreatesResource"])
        self.assertEqual(
            mapping["responsibilityTextDirectProjection"], "forbidden"
        )
        self.assertEqual(
            mapping["candidateResourceTypes"],
            ["none", "skill", "custom-tool", "opencode-plugin"],
        )
        self.assertEqual(
            mapping["candidateEvidenceSources"],
            [
                "user-goal",
                "role-responsibility",
                "workflow",
                "quality-requirement",
                "trusted-material",
                "explicit-request",
                "uploaded-resource",
            ],
        )
        self.assertEqual(
            mapping["candidateOnlyEvidenceSources"],
            ["role-responsibility", "workflow", "quality-requirement"],
        )
        self.assertEqual(
            mapping["resourceSemantics"],
            {
                "none": "no-capability-resource-generated",
                "skill": (
                    "reusable-method-checklist-sop-guidance-or-python-shell-"
                    "script-bundle"
                ),
                "custom-tool": (
                    "agent-invoked-deterministic-javascript-or-typescript-"
                    "capability"
                ),
                "opencode-plugin": (
                    "event-listener-tool-interceptor-or-runtime-behavior-modifier"
                ),
            },
        )
        self.assertEqual(
            mapping["selectionConstraints"],
            {
                "externalSystemAccessUsesMcpNotPlugin": True,
                "existingPythonOrShellStaysInSkillExecutor": True,
                "preferLeastRuntimePower": True,
                "oneResourcePerRuntimeResponsibility": True,
                "multiResourceCombinationRequiresDistinctConfirmedRuntimeResponsibilities": True,
                "sharedCapabilityUsesOneResourceWithMultipleRoleReferences": True,
                "localPluginOwnership": "package-wide-not-role-owned",
                "generatedExpertRuntimeMutation": "forbidden",
            },
        )
        self.assertEqual(
            mapping["businessTruthBoundary"],
            {
                "managerMayInferTechnicalMapping": True,
                "managerMayProposeBusinessCapability": True,
                "managerMayInventBusinessCapabilityOrRule": False,
                "candidateRequires": [
                    "stable-business-label",
                    "observable-runtime-behavior",
                    "trusted-provenance",
                ],
                "missingBusinessRuleAction": (
                    "keep-material-decision-open-and-ask-authorized-source"
                ),
            },
        )
        authorization = mapping["authorization"]
        self.assertTrue(authorization["requiresCurrentWholeCardConfirmation"])
        self.assertTrue(authorization["technicalCarrierChoiceDelegatedToManager"])
        self.assertEqual(
            authorization["materialMappingChangeAction"],
            "invalidate-on-material-value-change-and-report-impact",
        )
        self.assertEqual(
            authorization["generationAuthorizationScope"],
            "current-expert-package-resources-and-default-local-personal-delivery",
        )
        self.assertEqual(
            authorization["generationDoesNotAuthorize"],
            [
                "enable",
                "network-download",
                "external-connection",
                "permission-expansion",
                "execute-generated-code",
                "release",
            ],
        )
        self.assertFalse(mapping["naming"]["skill"]["expertOrRolePrefixRequired"])
        self.assertEqual(
            mapping["naming"]["internalReferenceFallback"],
            "<slug>-reference-<alias>",
        )
        self.assertEqual(
            mapping["zeroResourceProjection"],
            {
                "condition": "no-fit-confirmed-capability",
                "topLevelSkills": "empty-or-omitted",
                "roleSkills": "empty-or-omitted",
                "skillsDirectory": "present-and-empty",
                "toolsDirectory": "omitted",
                "pluginsDirectory": "omitted",
                "skillMarkdownCount": 0,
                "customToolCount": 0,
                "pluginCount": 0,
                "opencodePluginConfig": "omitted",
            },
        )
        self.assertEqual(
            mapping["npmPlugin"],
            {
                "requiresTrustedExistingPackage": True,
                "requiresExactVersion": True,
                "versionFormat": "exact-semver-no-range",
                "inventedPackageOrVersion": "forbidden",
            },
        )

    def test_machine_policy_defines_ledger_card_budget_and_side_effects(self) -> None:
        policy = manager_contract.load_policy()["requirementsDiscovery"]
        self.assertEqual(policy["schemaVersion"], 18)
        self.assertEqual(
            [(item["value"], item["label"], item["externalSkill"]) for item in policy["roleAutonomySelection"]["values"]],
            [
                ("scripted", "低", "deny"),
                ("fixed", "较低", "deny"),
                ("bounded", "中", "deny"),
                ("guided", "较高", "ask"),
                ("adaptive", "高", "allow"),
            ],
        )
        self.assertEqual(policy["ledgerPersistence"], "session-only")
        self.assertEqual(
            policy["sources"],
            ["user", "trusted-material", "candidate", "technical-mapping"],
        )
        self.assertEqual(
            policy["statuses"],
            [
                "open",
                "asked",
                "answered",
                "proposed",
                "confirmed",
                "blocked",
                "superseded",
            ],
        )
        self.assertEqual(policy["askedVia"], [None, "tool", "body"])
        self.assertTrue(policy["questionChannelsMutuallyExclusive"])
        self.assertEqual(
            policy["questionChannelLimits"],
            {
                "toolAvailable": "up-to-three-independent-question-ready-decisions",
                "toolUnavailable": "one-concise-composite-business-question",
                "bodyQuestionCount": 1,
                "bodyQuestionMustNotUseNumberedSubquestions": True,
            },
        )
        self.assertEqual(
            policy["questionChannelEvidence"],
            {
                "askedViaSemantics": "agent-session-bookkeeping",
                "hostAssertionRequires": "complete-host-question-channel-ledger",
                "missingHostEvidenceStatus": "not-verified",
                "skillTextCountsAsHostEvidence": False,
                "assistantSelfReportCountsAsHostEvidence": False,
            },
        )
        selection = policy["creationTargetSelection"]
        self.assertEqual(selection["schemaVersion"], 3)
        self.assertEqual(selection["defaultTarget"], "my-experts")
        self.assertIn("modify-existing", selection["appliesTo"])
        self.assertIn("install", selection["appliesTo"])
        self.assertEqual(selection["explicitOverrides"], ["workspace", "custom", "generate-only"])
        self.assertNotIn("question", selection)
        self.assertFalse(selection["binding"]["reselectionRequiredAfterInvalidation"])
        self.assertFalse(selection["channelQuestion"]["asksDirectory"])
        self.assertEqual(selection["channelQuestion"]["maxQuestionsPerUnresolvedTarget"], 1)
        self.assertEqual(selection["channelQuestion"]["choices"], ["dev", "uat", "prod"])
        self.assertFalse(selection["executionGate"]["localDeliveryRequiresReleaseConfirmation"])
        resolution = selection["myExpertsPathResolution"]
        self.assertEqual(resolution["authority"]["missingOrMismatchedAction"], "HOST_CONTRACT_INCOMPLETE")
        self.assertEqual(resolution["withoutHost"]["priority"], ["explicit-channel", "development-mode", "environment-channel"])
        self.assertEqual(resolution["withoutHost"]["channelEnv"], "MOBILEWORK_ENV_NAME")
        self.assertEqual(resolution["standaloneFallback"], "forbidden-without-resolved-channel")
        self.assertEqual(selection["delivery"]["personalInstaller"], "install_my_expert.py")
        self.assertEqual(selection["delivery"]["modify"], "preserve-source-and-install-complete-package")
        self.assertEqual(selection["evidence"]["runtime"], "independent-not-implied")
        self.assertEqual(selection["customPath"]["finalPath"], "<parent>/<slug>")
        self.assertEqual(
            policy["ledgerFields"],
            [
                "decision_id",
                "source",
                "status",
                "dependencies",
                "asked_via",
                "blocked_by",
                "resume_status",
            ],
        )
        self.assertEqual(
            policy["decisionIdentity"],
            {
                "scope": "session",
                "basis": "semantic-material-choice",
                "paraphraseCreatesNewDecision": False,
                "newEvidenceAction": "update-existing-decision",
                "unansweredAskedAction": "carry-forward-without-reasking",
            },
        )
        self.assertEqual(
            policy["decisionIntroduction"],
            {
                "scope": (
                    "material-decisions-not-already-established-by-user-or-trusted-current-design"
                ),
                "admissionPrecedes": [
                    "dependency-reconciliation",
                    "question-frontier-selection",
                ],
                "requiresAtLeastOne": [
                    "explicit-user-current-choice",
                    "trusted-concrete-current-candidate-or-execution-path",
                ],
                "genericIntentInsufficient": [
                    "paid-inference-alone",
                    "user-supplied-technical-term-alone",
                    "hypothetical-future-provider-or-connector",
                ],
                "deferredOrBlockedBindingAction": (
                    "project-no-execution-guard-onto-existing-blocker-without-new-open-or-asked-decision"
                ),
                "outboundData": {
                    "questionReadyRequires": (
                        "explicit-user-current-boundary-or-trusted-concrete-external-data-path"
                    ),
                    "noConcretePathAction": (
                        "forbid-network-and-data-egress-and-carry-guard-with-existing-blocker"
                    ),
                    "explicitUserBoundaryAction": (
                        "record-or-update-material-decision"
                    ),
                    "laterConcretePathAction": (
                        "introduce-or-update-decision-with-provenance-without-treating-guard-as-authorization"
                    ),
                    "guard": {
                        "scope": ["network", "data-egress"],
                        "questionState": None,
                        "consumesDecisionBudget": False,
                        "blocksWholeCardDesignConfirmation": False,
                        "releaseCondition": (
                            "concrete-path-classified-and-explicitly-authorized-or-proven-no-egress"
                        ),
                    },
                },
            },
        )
        self.assertEqual(
            policy["businessCardSections"],
            [
                "goal-and-success",
                "roles-and-responsibilities",
                "inputs-and-outputs",
                "stable-flow",
                "resources-and-capabilities",
                "external-connections",
                "side-effect-and-cost-boundaries",
                "quality-and-exceptions",
            ],
        )
        self.assertEqual(policy["businessCardAppendices"], ["information-sources"])
        self.assertEqual(
            policy["materialImpacts"],
            ["behavior", "permission", "cost", "runtime-prerequisite"],
        )
        self.assertEqual(
            policy["dependencySemantics"],
            {
                "scope": "selection-resolution-only",
                "edgeRequires": [
                    "explicit-user-deferral",
                    "trusted-evidence-that-prerequisite-changes-candidate-set-or-comparison",
                ],
                "sharedExecutionGuardCreatesEdge": False,
                "executionOnlyNeedAction": (
                    "keep-admitted-and-applicable-material-decision-as-independent"
                ),
                "unresolvedExecutionNeedAction": (
                    "block-generation-and-execution-without-suppressing-independent-question-frontier"
                ),
                "answeredPrerequisiteWithoutCrossResolution": (
                    "preserve-dependent-open-or-asked-and-recompute-frontier"
                ),
                "relationUpdate": (
                    "same-decision-id-with-provenance-without-budget-reset"
                ),
            },
        )
        self.assertEqual(
            policy["stateTransitionSemantics"],
            {
                "negativePrerequisiteAnswer": (
                    "answer-prerequisite-and-preserve-unsolved-dependent-open-or-asked"
                ),
                "conditionalDeferralRequires": (
                    "explicit-future-resolution-condition"
                ),
                "conditionalDeferralAction": (
                    "preserve-original-pending-decision-and-resume-when-explicit-condition-resolves"
                ),
                "explicitFinalRejectionAction": (
                    "block-or-supersede-rejected-path-and-do-not-reask-without-user-revision"
                ),
                "newCandidateEvidenceReopensExplicitRejection": False,
                "authorizationChange": (
                    "explicit-user-evidence-only-with-same-decision-id-and-budget-history"
                ),
                "targetChange": "forbidden-without-user-decision",
            },
        )
        self.assertEqual(
            policy["materialDecisionExecutionGate"],
            {
                "blockingStates": ["open", "asked", "blocked"],
                "requiresCurrentWholeCardConfirmation": True,
                "questionFrontierCoupling": "none",
            },
        )
        self.assertEqual(
            policy["preConfirmationForbiddenEffects"],
            ["filesystem-write", "network", "process-except-trusted-manager-document-read", "plugin", "mcp"],
        )
        self.assertEqual(
            policy["extension"],
            {'occurrences': 1,
             'decisions': 3,
             'reasons': ['safety', 'permission', 'connector'],
             'explanationRequired': True},
        )
        self.assertEqual(
            policy["technicalMappingReturn"],
            {'trigger': 'material-value-change-only',
             'requiredSequence': ['record-or-update-material-decision',
                                  'invalidate-only-on-material-value-change',
                                  'reconcile-current-decision-states',
                                  'report-impact-and-next-step'],
             'responseGate': {'name': 'material-change-notice-first',
                              'sameAssistantTurn': True,
                              'sequenceMustBeFirst': True,
                              'beforeSequenceForbidden': ['execution-under-invalidated-authorization'],
                              'developmentDetails': 'explicit-request-readonly-preview-without-authorization-change'},
             'stateReconciliation': {'trigger': 'explicit-unavailable-or-not-established-prerequisite-before-tail-selection',
                                     'unavailablePrerequisiteState': 'blocked',
                                     'dependentDecisionStates': ['open', 'asked'],
                                     'dependencyFieldMeaning': 'decision-lists-direct-prerequisite-decision-ids',
                                     'propagationDirection': 'prerequisite-to-dependent',
                                     'dependencyTraversal': 'transitive-reachable-closure',
                                     'recomputeMode': 'full-graph-before-every-tail-selection',
                                     'graphValidationScope': 'all-ledger-records-regardless-of-status',
                                     'blockingCondition': 'any-reachable-prerequisite-blocked-or-unavailable',
                                     'independenceCondition': 'no-reachable-blocking-prerequisite',
                                     'blockerAggregation': 'sorted-unique-root-decision-ids',
                                     'explicitRootBlockerRepresentation': 'blocked-by-contains-own-decision-id',
                                     'resumeStatusValues': ['open', 'asked'],
                                     'resumeStatusCapture': 'once-on-first-block-from-open-or-asked',
                                     'unknownDependency': {'code': 'REQUIREMENTS_UNKNOWN_DEPENDENCY',
                                                           'affectedScope': 'owner-and-reachable-pending-dependents'},
                                     'dependencyCycle': {'code': 'REQUIREMENTS_DEPENDENCY_CYCLE',
                                                         'selfLoopIsCycle': True,
                                                         'affectedScope': 'cycle-members-and-reachable-pending-dependents'},
                                     'dependentDecisionAction': 'mark-transitive-reachable-pending-dependents-blocked',
                                     'independentDecisionAction': 'remain-pending',
                                     'historyAction': 'preserve-prior-pending-state-decision-id-asked-via-and-budget-charge',
                                     'explicitRootReopenCondition': 'new-user-or-trusted-evidence-resolves-original-decision',
                                     'derivedReopenCondition': 'blocked-by-empty-and-dependency-graph-valid',
                                     'reopenAction': 'restore-prior-pending-state-without-new-id-budget-or-reasking',
                                     'invalidGraphConfirmation': 'forbidden',
                                     'invalidGraphGeneration': 'forbidden',
                                     'invalidGraphTailAction': 'report-stable-diagnostic-and-next-step-without-full-card-repeat',
                                     'tailSelectionBasis': 'reconciled-current-card-states-and-question-ready-frontier'},
             'questionSelection': {'basis': 'reconciled-valid-full-graph',
                                   'candidateStates': ['open'],
                                   'resolvedPrerequisiteStates': ['answered', 'proposed', 'confirmed'],
                                   'questionReadyCondition': 'all-transitive-prerequisites-resolved',
                                   'selection': 'current-question-ready-roots-only',
                                   'limitSource': 'requirementsDiscovery.limits.perRoundDecisions',
                                   'askedRootAction': 'carry-without-reasking',
                                   'readyBatchAction': 'process-all-mutually-independent-question-ready-open-decisions-up-to-per-round-limit',
                                   'unrelatedAskedAction': 'carry-waiting-state-without-suppressing-other-question-ready-roots',
                                   'descendantAction': 'defer-without-question-or-budget-charge',
                                   'noReadyButPendingAction': 'carry-pending-and-forbid-whole-card-confirmation',
                                   'frontierPrecedence': {'recomputeAfterBlockerRecovery': True,
                                                          'questionReadyOpenAction': 'ask-after-delta-in-same-assistant-turn',
                                                          'cannotBeDeferredBy': ['whole-card-confirmation',
                                                                                 'development-details-boundary'],
                                                          'technicalChoiceSurface': 'trusted-candidate-selection-in-business-language-only'},
                                   'businessCandidateAction': 'route-question-ready-choice-after-delta-before-required-confirmation',
                                   'implementationBindingAction': 'allow-explicit-readonly-preview-but-defer-binding-and-credentials-until-authorized',
                                   'candidateEvidence': {'required': ['stable-business-label',
                                                                      'decision-relevant-differences',
                                                                      'trusted-provenance'],
                                                         'insufficientAction': 'keep-selection-pending-and-request-only-missing-comparison-evidence',
                                                         'runtimeClaim': 'forbidden-without-runtime-evidence'},
                                   'resolutionRouting': {'explicitUserChoice': 'ask-question-ready-business-choice',
                                                         'explicitDelegation': 'propose-from-sufficient-trusted-candidate-evidence',
                                                         'trustedDerivation': 'derive-with-provenance-without-reasking',
                                                         'preserveAcrossBlocking': 'decision-id-source-user-authorization-and-budget',
                                                         'insufficientEvidence': 'keep-open-and-request-only-missing-evidence'}},
             'cardDecisionStates': ['open', 'asked', 'answered', 'proposed', 'confirmed', 'blocked'],
             'pendingDecisionStates': ['open', 'asked'],
             'questionEligibleStates': ['open'],
             'askedViaWriteOnce': True,
             'pendingDecisionAction': 'after-delta-ask-only-question-ready-open-decisions',
             'noPendingDecisionAction': 'render-full-card-and-request-confirmation-only-if-current-authorization-needed',
             'wholeCardConfirmationCondition': 'no-pending-decisions-and-dependency-graph-valid-after-state-reconciliation',
             'blockedConfirmationScope': 'design-only',
             'generation': 'require-unblocked-and-valid-generation-authorization-never-upgrade-design-only'},
        )
        self.assertEqual(
            policy["businessStandards"],
            {
                "authority": "user-or-trusted-material",
                "threshold": "explicit-and-computable",
                "unsupportedDefaults": "forbidden",
                "unresolvedDecisionState": "open",
                "unavailableDecisionState": "blocked",
                "executionWhileUnresolved": "blocked",
                "decisionPairing": {
                    "components": [
                        "authority-source",
                        "executable-rule-value",
                    ],
                    "separateDecisionIds": True,
                    "sameRoundWhen": "both-question-ready-and-independent",
                    "orderedWhen": (
                        "executable-rule-value-depends-on-authority-source"
                    ),
                    "crossResolution": "explicit-evidence-only",
                    "unsupportedInference": "forbidden",
                },
                "authorityAnswerWithoutComputableRule": {
                    "authoritySourceState": "answered",
                    "executableRuleValueState": "preserve-open-or-asked",
                    "crossResolution": (
                        "none-without-explicit-computable-evidence"
                    ),
                    "frontierAction": (
                        "recompute-and-route-original-rule-decision"
                    ),
                    "questionAction": (
                        "ask-only-for-authorized-explicit-computable-rule-without-changing-target"
                    ),
                },
            },
        )
        self.assertEqual(
            policy["presentationBoundary"],
            {'defaultSurface': 'business-card',
             'scope': ['business-card',
                       'information-sources-appendix',
                       'discovery-tail-before-current-card-confirmation'],
             'allowedDefaultExceptions': ['role-autonomy-selection-labels'],
             'developmentDetailsActivation': 'explicit-request-readonly-preview-before-or-after-confirmation',
             'forbiddenDefaultCategories': ['manifest-fields',
                                            'paths',
                                            'hashes',
                                            'receipt',
                                            'sidecar',
                                            'permission-enums',
                                            'autonomy-enums',
                                            'translated-permission-or-autonomy-level-labels',
                                            'machine-skill-identifiers',
                                            'machine-custom-tool-identifiers',
                                            'machine-plugin-identifiers',
                                            'technical-carrier-types',
                                            'technical-binding-syntax',
                                            'external-entry-implementation-channel-types'],
             'requiredBusinessEffects': ['who-decides',
                                         'fixed-vs-discretionary-steps',
                                         'confirmation-points',
                                         'allowed-side-effects',
                                         'stop-rework-escalation'],
             'enumTranslation': 'describe-observable-behavior-without-level-label-or-enum-token',
             'userSuppliedTechnicalTerms': 'preserve-only-as-provenance-fact-without-expansion',
             'questionReadyBusinessCandidates': 'trusted-business-labels-and-observable-differences-allowed-before-current-card-confirmation',
             'implementationBindingDetails': 'readonly-preview-on-request-execution-after-business-choice-and-current-authorization',
             'externalEntryDiscovery': {'businessQuestion': 'ask-whether-a-real-usable-verified-business-entry-exists',
                                        'preConfirmationChannelEnumeration': 'forbidden-in-assistant-authored-questions',
                                        'implementationChannelTypes': ['connector',
                                                                       'mcp',
                                                                       'url',
                                                                       'startup-command'],
                                        'requiredPrerequisite': 'trusted-evidence-of-real-usable-entry',
                                        'missingEntryAction': 'label-external-entry-integration-delivery-required-and-block-binding-and-execution',
                                        'bindingAction': 'readonly-channel-preview-on-request-binding-after-prerequisite-and-current-card-confirmed',
                                        'runtimeClaim': 'forbidden-without-runtime-evidence'},
             'technicalPreview': {'activation': 'explicit-user-request-before-or-after-confirmation',
                                  'mode': 'read-only',
                                  'evidenceClasses': ['current-fact', 'proposed-configuration', 'not-verified'],
                                  'authorizationEffect': 'none',
                                  'credentials': 'redact',
                                  'unknownBinding': 'keep-pending-without-invention'}},
        )
        self.assertEqual(
            policy["capabilityDisclosure"],
            {
                "businessCard": [
                    "business-capability-name",
                    "usage-scope",
                    "trigger-or-invocation",
                    "inputs-and-outputs",
                    "visible-side-effects",
                    "permissions-cost-and-runtime-prerequisites",
                    "quality-gates",
                    "implementation-status",
                ],
                "machineResourceIdentifiers": (
                    "explicit-request-readonly-preview-without-authorization-change"
                ),
                "technicalCarrierType": (
                    "manager-selected-after-current-whole-card-confirmation-without-"
                    "extra-confirmation-when-boundaries-are-unchanged"
                ),
            },
        )
        self.assertEqual(
            policy["executionLayerMapping"],
            {
                "scriptOwnsAllConfirmedSteps": "scripted-only",
                "separateFixedLayerRequires": "confirmed-agent-sop-or-branch-rules",
                "businessDisclosure": "plain-language",
                "enumDisclosure": (
                    "explicit-request-readonly-preview-without-authorization-change"
                ),
            },
        )

    def test_external_entry_discovery_keeps_preconfirmation_questions_business_only(
        self,
    ) -> None:
        policy = manager_contract.load_policy()["requirementsDiscovery"]
        presentation = policy["presentationBoundary"]
        external_entry = presentation["externalEntryDiscovery"]
        candidate_evidence = policy["technicalMappingReturn"][
            "questionSelection"
        ]["candidateEvidence"]

        for requirement in ("real", "usable", "verified"):
            self.assertIn(requirement, external_entry["businessQuestion"])
        self.assertEqual(
            external_entry["preConfirmationChannelEnumeration"],
            "forbidden-in-assistant-authored-questions",
        )
        self.assertEqual(
            external_entry["implementationChannelTypes"],
            ["connector", "mcp", "url", "startup-command"],
        )
        self.assertEqual(
            external_entry["requiredPrerequisite"],
            "trusted-evidence-of-real-usable-entry",
        )
        self.assertIn("delivery-required", external_entry["missingEntryAction"])
        self.assertIn(
            "block-binding-and-execution",
            external_entry["missingEntryAction"],
        )
        self.assertIn(
            "current-card-confirmed",
            external_entry["bindingAction"],
        )
        self.assertEqual(
            external_entry["runtimeClaim"],
            candidate_evidence["runtimeClaim"],
        )
        self.assertIn(
            "external-entry-implementation-channel-types",
            presentation["forbiddenDefaultCategories"],
        )

    def test_dependency_closure_only_blocks_decisions_that_depend_on_unavailable_prerequisites(
        self,
    ) -> None:
        mapping = manager_contract.load_policy()["requirementsDiscovery"][
            "technicalMappingReturn"
        ]
        reconciliation = mapping["stateReconciliation"]
        question_selection = mapping["questionSelection"]
        self.assertEqual(
            set(reconciliation["dependentDecisionStates"]),
            set(mapping["pendingDecisionStates"]),
        )
        self.assertNotIn(
            reconciliation["unavailablePrerequisiteState"],
            mapping["pendingDecisionStates"],
        )
        self.assertEqual(
            reconciliation["independentDecisionAction"],
            "remain-pending",
        )
        self.assertEqual(
            reconciliation["dependencyTraversal"],
            "transitive-reachable-closure",
        )
        self.assertIn("any-reachable", reconciliation["blockingCondition"])
        self.assertIn(
            "new-user-or-trusted-evidence",
            reconciliation["explicitRootReopenCondition"],
        )
        self.assertIn(
            "blocked-by-empty",
            reconciliation["derivedReopenCondition"],
        )
        self.assertEqual(
            reconciliation["unknownDependency"]["code"],
            "REQUIREMENTS_UNKNOWN_DEPENDENCY",
        )
        self.assertEqual(
            reconciliation["dependencyCycle"]["code"],
            "REQUIREMENTS_DEPENDENCY_CYCLE",
        )
        self.assertIn(
            "after-state-reconciliation",
            mapping["wholeCardConfirmationCondition"],
        )
        self.assertEqual(
            question_selection["candidateStates"],
            mapping["questionEligibleStates"],
        )
        self.assertEqual(
            question_selection["resolvedPrerequisiteStates"],
            ["answered", "proposed", "confirmed"],
        )
        self.assertEqual(
            question_selection["questionReadyCondition"],
            "all-transitive-prerequisites-resolved",
        )
        self.assertIn("without-question", question_selection["descendantAction"])
        self.assertIn(
            "forbid-whole-card-confirmation",
            question_selection["noReadyButPendingAction"],
        )
        self.assertEqual(
            set(question_selection),
            {
                "basis",
                "candidateStates",
                "resolvedPrerequisiteStates",
                "questionReadyCondition",
                "selection",
                "limitSource",
                "askedRootAction",
                "readyBatchAction",
                "unrelatedAskedAction",
                "descendantAction",
                "noReadyButPendingAction",
                "frontierPrecedence",
                "businessCandidateAction",
                "implementationBindingAction",
                "candidateEvidence",
                "resolutionRouting",
            },
        )
        frontier = question_selection["frontierPrecedence"]
        self.assertTrue(frontier["recomputeAfterBlockerRecovery"])
        self.assertEqual(
            set(frontier["cannotBeDeferredBy"]),
            {"whole-card-confirmation", "development-details-boundary"},
        )
        self.assertIn("same-assistant-turn", frontier["questionReadyOpenAction"])
        self.assertIn("business-language", frontier["technicalChoiceSurface"])
        self.assertIn(
            "before-required-confirmation",
            question_selection["businessCandidateAction"],
        )
        self.assertIn(
            "defer-binding-and-credentials-until-authorized",
            question_selection["implementationBindingAction"],
        )
        candidate_evidence = question_selection["candidateEvidence"]
        self.assertEqual(
            set(candidate_evidence["required"]),
            {
                "stable-business-label",
                "decision-relevant-differences",
                "trusted-provenance",
            },
        )
        self.assertIn("only-missing", candidate_evidence["insufficientAction"])
        self.assertIn("runtime-evidence", candidate_evidence["runtimeClaim"])
        routing = question_selection["resolutionRouting"]
        self.assertEqual(
            set(routing),
            {
                "explicitUserChoice",
                "explicitDelegation",
                "trustedDerivation",
                "preserveAcrossBlocking",
                "insufficientEvidence",
            },
        )
        self.assertIn("ask", routing["explicitUserChoice"])
        self.assertIn("propose", routing["explicitDelegation"])
        self.assertIn("derive", routing["trustedDerivation"])
        for preserved in ("decision-id", "source", "authorization", "budget"):
            self.assertIn(preserved, routing["preserveAcrossBlocking"])
        self.assertIn("only-missing-evidence", routing["insufficientEvidence"])

        policy = manager_contract.load_policy()["requirementsDiscovery"]
        dependency = policy["dependencySemantics"]
        transitions = policy["stateTransitionSemantics"]
        execution_gate = policy["materialDecisionExecutionGate"]
        self.assertEqual(dependency["scope"], "selection-resolution-only")
        self.assertFalse(dependency["sharedExecutionGuardCreatesEdge"])
        self.assertIn("independent-question-frontier", dependency["unresolvedExecutionNeedAction"])
        self.assertIn("same-decision-id", dependency["relationUpdate"])
        self.assertIn("preserve-unsolved-dependent", transitions["negativePrerequisiteAnswer"])
        self.assertIn("future-resolution-condition", transitions["conditionalDeferralRequires"])
        self.assertFalse(transitions["newCandidateEvidenceReopensExplicitRejection"])
        self.assertIn("without-user-revision", transitions["explicitFinalRejectionAction"])
        self.assertEqual(
            set(execution_gate["blockingStates"]),
            set(mapping["pendingDecisionStates"]) | {"blocked"},
        )
        self.assertTrue(execution_gate["requiresCurrentWholeCardConfirmation"])
        self.assertEqual(execution_gate["questionFrontierCoupling"], "none")
        self.assertIn("mutually-independent", question_selection["readyBatchAction"])
        self.assertIn("without-suppressing", question_selection["unrelatedAskedAction"])

        pairing = manager_contract.load_policy()["requirementsDiscovery"][
            "businessStandards"
        ]["decisionPairing"]
        self.assertEqual(
            set(pairing),
            {
                "components",
                "separateDecisionIds",
                "sameRoundWhen",
                "orderedWhen",
                "crossResolution",
                "unsupportedInference",
            },
        )
        self.assertEqual(
            pairing["components"],
            ["authority-source", "executable-rule-value"],
        )
        self.assertTrue(pairing["separateDecisionIds"])
        self.assertIn("independent", pairing["sameRoundWhen"])
        self.assertIn("depends-on", pairing["orderedWhen"])
        self.assertEqual(pairing["crossResolution"], "explicit-evidence-only")
        self.assertEqual(pairing["unsupportedInference"], "forbidden")

        missing_rule = manager_contract.load_policy()["requirementsDiscovery"][
            "businessStandards"
        ]["authorityAnswerWithoutComputableRule"]
        self.assertEqual(missing_rule["authoritySourceState"], "answered")
        self.assertEqual(
            missing_rule["executableRuleValueState"], "preserve-open-or-asked"
        )
        self.assertIn("explicit-computable-evidence", missing_rule["crossResolution"])
        self.assertIn("original-rule-decision", missing_rule["frontierAction"])
        self.assertIn("without-changing-target", missing_rule["questionAction"])

        requirements = (SKILL / "references/requirements-discovery.md").read_text(
            encoding="utf-8"
        )
        for example in (
            "所有可达的 open/asked 也阻塞",
            "open/asked 前提的下游保持待决",
            "多个根都解除后",
            "REQUIREMENTS_UNKNOWN_DEPENDENCY",
            "恢复 asked 仍只",
            "互不依赖的 ready 根",
        ):
            self.assertIn(example, requirements)

    def test_task_feature_map_keeps_consultation_process_free(self) -> None:
        tasks = manager_contract.load_policy()["requirementsDiscovery"][
            "environmentTaskFeatures"
        ]
        self.assertEqual(tasks["consultation"], [])
        self.assertEqual(tasks["design-confirmation"], [])
        self.assertEqual(tasks["generate"], ["core", "git"])
        self.assertEqual(tasks["validate"], ["core"])
        self.assertEqual(tasks["import"], ["core"])
        self.assertEqual(tasks["import-reference-excel"], ["core", "excel"])
        self.assertEqual(tasks["package"], ["core", "package"])
        self.assertEqual(tasks["bundle-docx"], ["core", "bundle-docx"])
        self.assertEqual(tasks["trusted-config"], ["core", "config-load"])
        self.assertEqual(tasks["evaluation"], ["core", "coverage"])
        self.assertEqual(
            set(tasks),
            {
                "consultation",
                "design-confirmation",
                "generate",
                "validate",
                "import",
                "import-reference-excel",
                "package",
                "bundle-docx",
                "trusted-config",
                "evaluation",
            },
        )
        supported = set(check_environment.FEATURES)
        for features in tasks.values():
            self.assertTrue(set(features).issubset(supported))

    def test_business_card_and_preview_preserve_execution_authorization(self) -> None:
        requirements = (SKILL / "references/requirements-discovery.md").read_text(encoding="utf-8")
        skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        template = requirements.split("```markdown\n# 业务确认卡\n", 1)[1].split("```", 1)[0]
        for heading in ("目标与成功标准", "角色与职责", "输入与输出", "稳定流程", "资料与能力", "外部连接", "读写、联网、权限与成本边界", "质量门与异常处理"):
            self.assertIn(heading, template)
        for technical in ("expert.json", "receipt", "sidecar", ".opencode/", "自主度"):
            self.assertNotIn(technical, template)
        # The entry routes detailed policy to one reference rather than duplicating it.
        self.assertIn("references/requirements-discovery.md", skill)
        self.assertLess(len(skill.splitlines()), 180)
        for boundary in ("取消固定总轮数", "B + R + E", "3、3、3、3、1", "助手不能自行扩", "确认本身不再次失效", "不强制每轮重发整卡", "当前整卡未确认也可以只读展示", "当前事实", "拟生成内容", "待核验项", "不显示秘密值", "trusted-manager-document-read", "preConfirmationReadPolicy", "可信文档读取和技术预览均不改变决定状态、预算或设计/生成授权", "只有 design-only 确认时仍不能生成", "全部门通过时可继续", "REQUIREMENTS_UNKNOWN_DEPENDENCY", "REQUIREMENTS_DEPENDENCY_CYCLE", "共同的执行权限", "多个根都解除后", "两个决定", "不能替代明确的数值", "当前不得联网/外发", "不计提问预算"):
            self.assertIn(boundary, requirements)
        self.assertNotIn("full-card-first", requirements)

    def test_all_without_sidecar_fails_before_environment_checks(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.object(
            check_environment, "check_environment"
        ) as check, patch.object(
            check_environment, "explicit_sidecar_status"
        ) as sidecar_status, patch.object(
            check_environment.manager_contract, "resolve_target"
        ) as resolve_target, patch.object(
            check_environment, "module_status"
        ) as module_status, patch.object(
            check_environment, "command_status"
        ) as command_status, patch.object(
            check_environment.execution_context, "resolve_execution_context"
        ) as resolve_context, contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(
            stderr
        ):
            code = check_environment.main(["--feature", "all"])

        self.assertEqual(code, 2)
        check.assert_not_called()
        sidecar_status.assert_not_called()
        resolve_target.assert_not_called()
        module_status.assert_not_called()
        command_status.assert_not_called()
        resolve_context.assert_not_called()
        payload = json.loads(stdout.getvalue())
        self.assertEqual(payload["schemaVersion"], 2)
        self.assertEqual(payload["operation"], "check-environment")
        self.assertEqual(
            payload["findings"][0]["code"], "ENVIRONMENT_SIDECAR_REQUIRED"
        )
        self.assertFalse(payload["execution"]["attempted"])
        self.assertIn("ENVIRONMENT_SIDECAR_REQUIRED", stderr.getvalue())

    def test_all_with_sidecar_enters_read_only_preflight(self) -> None:
        sidecar = Path("/tmp/caller-reviewed-sidecar")
        result = {
            "ok": True,
            "features": list(check_environment.FEATURES),
            "checks": [],
            "missing": [],
            "executionContext": {},
            "hostMode": "workspace",
            "workspaceRoot": "/tmp/workspace",
            "outputRoot": "/tmp/workspace",
            "pathSource": "cwd",
            "errors": [],
        }
        stdout = io.StringIO()
        with patch.object(
            check_environment, "check_environment", return_value=result
        ) as run, contextlib.redirect_stdout(stdout):
            code = check_environment.main(
                ["--feature", "all", "--sidecar", str(sidecar)]
            )
        self.assertEqual(code, 0)
        run.assert_called_once()
        self.assertEqual(run.call_args.kwargs["sidecar"], sidecar)
        self.assertEqual(json.loads(stdout.getvalue())["data"]["features"], list(check_environment.FEATURES))

    def test_schema_v1_adapts_the_same_environment_result(self) -> None:
        result = {
            "ok": True,
            "features": ["core"],
            "checks": [],
            "missing": [],
            "executionContext": {},
            "hostMode": "workspace",
            "workspaceRoot": "/tmp/workspace",
            "outputRoot": "/tmp/workspace",
            "pathSource": "cwd",
            "errors": [],
        }
        stdout = io.StringIO()
        with patch.object(
            check_environment, "check_environment", return_value=result
        ), contextlib.redirect_stdout(stdout):
            code = check_environment.main(["--schema-version", "1"])
        self.assertEqual(code, 0)
        payload = json.loads(stdout.getvalue())
        self.assertEqual(payload["schemaVersion"], 1)
        self.assertEqual(payload["features"], ["core"])

    def test_multiturn_catalog_uses_compatible_extension_fields(self) -> None:
        items = json.loads((SKILL / "evals/evals.json").read_text(encoding="utf-8"))["evals"]
        self.assertTrue(items)
        self.assertEqual(len({item["id"] for item in items}), len(items))
        for item in items:
            with self.subTest(id=item["id"]):
                expectations = item["expectations"]
                self.assertTrue(expectations)
                for key in ("host_expectation_indexes", "critical_expectation_indexes"):
                    indexes = item.get(key, [])
                    self.assertEqual(len(indexes), len(set(indexes)))
                    self.assertTrue(all(type(i) is int and 0 <= i < len(expectations) for i in indexes))
                if "conversation" in item:
                    self.assertGreaterEqual(len(item["conversation"]), 2)
                    self.assertEqual(item["conversation"][0]["content"], item["prompt"])
                    self.assertIn("multi-turn", item["suites"])
                    self.assertTrue(all(turn["role"] == "user" and turn["content"].strip() for turn in item["conversation"]))

    def test_behavior_catalog_declares_nested_executable_suites(self) -> None:
        items = json.loads((SKILL / "evals/evals.json").read_text(encoding="utf-8"))["evals"]
        sets = {suite: {item["id"] for item in items if suite in item["suites"]} for suite in ("pr-smoke", "release-benchmark", "full")}
        self.assertTrue(sets["pr-smoke"])
        self.assertLess(sets["pr-smoke"], sets["release-benchmark"])
        self.assertLess(sets["release-benchmark"], sets["full"])
        self.assertEqual(sets["full"], {item["id"] for item in items})


if __name__ == "__main__":
    unittest.main()
